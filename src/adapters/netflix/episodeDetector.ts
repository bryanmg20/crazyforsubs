import { findBySeasonEpisode, findByTitle } from '../../domain/episodeCatalog';
import type { EpisodeRef } from '../../domain/models';
import {
  CONTENT_SOURCE,
  isBridgeMessage,
  type ContentToBridgeMessage,
  type NetflixBridgeMetadata,
} from './bridgeProtocol';

export interface EpisodeDetectionSignals {
  url: string;
  metadata?: Partial<NetflixBridgeMetadata> | null;
  domTitleTexts?: readonly string[];
  documentTitle?: string;
}

export type EpisodeDetectionResult =
  | { kind: 'friends'; episode: EpisodeRef; videoId: string | null }
  | { kind: 'not_friends' }
  | { kind: 'unknown' };

const FRIENDS_SHOW_RE = /\bfriends\b/i;

const SEASON_EPISODE_PATTERNS: RegExp[] = [
  /\b[ST](\d{1,2})\s*[:.\-\s|]?\s*E(\d{1,2})\b/i,
  /\b(?:season|temporada)\s*(\d{1,2})\s*[,:\-–|/\s]+\s*(?:episode|episodio|ep\.?)\s*(\d{1,2})\b/i,
  /\b(\d{1,2})\s*x\s*(\d{1,2})\b/i,
];

const BARE_EPISODE_PATTERN = /\b(?:episode|episodio|ep\.?)\s*(\d{1,2})\b/i;

function extractSeasonEpisode(
  text: string,
  fallbackSeason?: number | null,
): { season: number; episode: number } | null {
  for (const pattern of SEASON_EPISODE_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      const season = Number.parseInt(match[1], 10);
      const episode = Number.parseInt(match[2], 10);
      if (Number.isFinite(season) && Number.isFinite(episode)) {
        return { season, episode };
      }
    }
  }

  if (typeof fallbackSeason === 'number' && Number.isFinite(fallbackSeason)) {
    const bareMatch = text.match(BARE_EPISODE_PATTERN);
    if (bareMatch) {
      const episode = Number.parseInt(bareMatch[1], 10);
      if (Number.isFinite(episode)) {
        return { season: fallbackSeason, episode };
      }
    }
  }

  return null;
}

function extractVideoIdFromUrl(url: string): string | null {
  const match = url.match(/\/watch\/(\d+)/);
  return match ? match[1] : null;
}

export function detectEpisodeFromSignals(
  signals: EpisodeDetectionSignals,
): EpisodeDetectionResult {
  const videoId = extractVideoIdFromUrl(signals.url);
  if (!videoId) {
    return { kind: 'not_friends' };
  }

  const meta = signals.metadata;
  const domTexts = (signals.domTitleTexts ?? [])
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const combinedText = [
    meta?.showTitle ?? '',
    meta?.episodeTitle ?? '',
    ...domTexts,
    signals.documentTitle ?? '',
  ]
    .filter(Boolean)
    .join(' | ');

  // Reject explicitly non-Friends titles when showTitle metadata is present
  if (meta?.showTitle && !FRIENDS_SHOW_RE.test(meta.showTitle)) {
    return { kind: 'not_friends' };
  }

  const mentionsFriends = FRIENDS_SHOW_RE.test(combinedText);

  // 1. Prefer structured metadata from the MAIN-world page-bridge
  if (
    mentionsFriends &&
    typeof meta?.season === 'number' &&
    typeof meta?.episode === 'number'
  ) {
    const found = findBySeasonEpisode(meta.season, meta.episode);
    if (found) {
      return { kind: 'friends', episode: found, videoId };
    }
  }

  // 2. Try DOM season/episode patterns (S1:E1, T1:E1, Season 1 | Episode 3, Temporada 1 | Ep. 1, etc.)
  if (mentionsFriends) {
    for (const candidate of [combinedText, ...domTexts]) {
      const se = extractSeasonEpisode(candidate, meta?.season);
      if (se) {
        const found = findBySeasonEpisode(se.season, se.episode);
        if (found) {
          return { kind: 'friends', episode: found, videoId };
        }
      }
    }
  }

  // 3. Fallback: match by episode title alone (works even if show label is hidden/localized)
  const titleCandidates = [
    ...(meta?.episodeTitle ? [meta.episodeTitle] : []),
    ...domTexts,
  ];
  for (const rawTitle of titleCandidates) {
    const found = findByTitle(rawTitle);
    if (found) {
      return { kind: 'friends', episode: found, videoId };
    }
  }

  // Be conservative when on /watch/*: only return not_friends if explicit title DOM nodes
  // exist, don't mention Friends, and didn't match any Friends episode title.
  if (
    !mentionsFriends &&
    domTexts.length > 0 &&
    domTexts.every((t) => !/^netflix$/i.test(t) && t.length > 2)
  ) {
    return { kind: 'not_friends' };
  }

  return { kind: 'unknown' };
}

export type EpisodeDetectionListener = (result: EpisodeDetectionResult) => void;

const DOM_MUTATION_DEBOUNCE_MS = 250;
const URL_POLL_INTERVAL_MS = 1500;

export class NetflixEpisodeDetector {
  private lastUrl = '';
  private lastEmittedKey = '';
  private lastResult: EpisodeDetectionResult | null = null;
  private latestMetadata: NetflixBridgeMetadata | null = null;
  private isObservingDom = false;
  private domDebounceTimer: number | null = null;
  private readonly listeners = new Set<EpisodeDetectionListener>();

  private readonly observer: MutationObserver;
  private readonly pollTimer: number;
  private readonly originalPushState: History['pushState'];
  private readonly originalReplaceState: History['replaceState'];

  private readonly handlePopState = (): void => {
    this.onNavigationMaybeChanged();
  };

  private readonly handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || !isBridgeMessage(event.data)) {
      return;
    }
    if (event.data.type === 'METADATA_RESPONSE') {
      this.latestMetadata = event.data.metadata;
      this.evaluate();
    }
  };

  constructor() {
    this.originalPushState = history.pushState.bind(history);
    this.originalReplaceState = history.replaceState.bind(history);

    history.pushState = (...args) => {
      this.originalPushState(...args);
      this.onNavigationMaybeChanged();
    };
    history.replaceState = (...args) => {
      this.originalReplaceState(...args);
      this.onNavigationMaybeChanged();
    };

    window.addEventListener('popstate', this.handlePopState);
    window.addEventListener('message', this.handleWindowMessage);

    this.observer = new MutationObserver(() => {
      this.scheduleDomEvaluation();
    });

    this.pollTimer = window.setInterval(() => {
      const currentUrl = window.location.href;
      if (currentUrl !== this.lastUrl) {
        this.onNavigationMaybeChanged();
        return;
      }
      // Only poll metadata while the current /watch/* episode is still unresolved
      if (this.isUnresolvedWatchPage()) {
        this.requestMetadata(false);
        this.evaluate();
      }
    }, URL_POLL_INTERVAL_MS);

    this.onNavigationMaybeChanged();
  }

  subscribe(listener: EpisodeDetectionListener): () => void {
    this.listeners.add(listener);
    if (this.lastResult !== null) {
      listener(this.lastResult);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  requestMetadata(includeCues = false): void {
    const message: ContentToBridgeMessage = {
      source: CONTENT_SOURCE,
      type: 'METADATA_REQUEST',
      includeCues,
    };
    window.postMessage(message, '*');
  }

  dispose(): void {
    history.pushState = this.originalPushState;
    history.replaceState = this.originalReplaceState;
    window.removeEventListener('popstate', this.handlePopState);
    window.removeEventListener('message', this.handleWindowMessage);
    this.stopDomObserver();
    window.clearInterval(this.pollTimer);
    this.listeners.clear();
  }

  private isUnresolvedWatchPage(): boolean {
    if (!extractVideoIdFromUrl(window.location.href)) {
      return false;
    }
    return this.lastResult === null || this.lastResult.kind === 'unknown';
  }

  private startDomObserver(): void {
    if (this.isObservingDom || !document.documentElement) {
      return;
    }
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
    this.isObservingDom = true;
  }

  private stopDomObserver(): void {
    if (this.domDebounceTimer !== null) {
      window.clearTimeout(this.domDebounceTimer);
      this.domDebounceTimer = null;
    }
    if (this.isObservingDom) {
      this.observer.disconnect();
      this.isObservingDom = false;
    }
  }

  private scheduleDomEvaluation(): void {
    if (this.domDebounceTimer !== null) {
      return;
    }
    this.domDebounceTimer = window.setTimeout(() => {
      this.domDebounceTimer = null;
      this.onNavigationMaybeChanged();
    }, DOM_MUTATION_DEBOUNCE_MS);
  }

  private onNavigationMaybeChanged(): void {
    const currentUrl = window.location.href;
    if (currentUrl !== this.lastUrl) {
      this.lastUrl = currentUrl;
      this.latestMetadata = null;
      this.lastEmittedKey = '';
      this.lastResult = null;
      if (extractVideoIdFromUrl(currentUrl)) {
        this.startDomObserver();
        this.requestMetadata(true);
      } else {
        this.stopDomObserver();
      }
    }
    this.evaluate();
  }

  private collectDomTitleTexts(): string[] {
    const selectors = [
      '[data-uia="video-title"]',
      '[data-uia="video-title"] h4',
      '[data-uia="video-title"] span',
      '[data-uia="video-title"] p',
      '.watch-video--title',
      '.video-title',
    ];
    const results: string[] = [];
    for (const selector of selectors) {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text && !results.includes(text)) {
          results.push(text);
        }
      }
    }
    return results;
  }

  private evaluate(): void {
    const result = detectEpisodeFromSignals({
      url: window.location.href,
      metadata: this.latestMetadata,
      domTitleTexts: this.collectDomTitleTexts(),
      documentTitle: document.title,
    });

    const key =
      result.kind === 'friends'
        ? `friends:${result.videoId}:${result.episode.episodeId}`
        : `${result.kind}:${extractVideoIdFromUrl(window.location.href) ?? 'none'}`;

    if (key === this.lastEmittedKey) {
      return;
    }

    if (result.kind === 'unknown' && this.lastEmittedKey.startsWith('friends:')) {
      return;
    }

    this.lastEmittedKey = key;
    this.lastResult = result;
    if (result.kind === 'friends' || result.kind === 'not_friends') {
      this.stopDomObserver();
    }
    for (const listener of this.listeners) {
      listener(result);
    }
  }
}
