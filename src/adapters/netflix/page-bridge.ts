import type { SubtitleCue } from '../../domain/models';
import {
  BRIDGE_SOURCE,
  isContentToBridgeMessage,
  type BridgeToContentMessage,
  type NetflixBridgeMetadata,
} from './bridgeProtocol';
import {
  extractEpisodeFromVideoMetadata,
  indexAllEpisodesFromMetadata,
} from './netflixMetadataParser';
import {
  extractTtmlDocumentsFromBinary,
  isConflictingSubtitleTrack,
  isEnglishTtml,
  parseTtml,
  parseWebVtt,
} from './ttmlParser';

interface BridgeWindow extends Window {
  __crazyForSubsBridgeInstalled?: boolean;
  __crazyForSubsDebug?: () => Record<string, unknown>;
  netflix?: {
    appContext?: {
      state?: {
        playerApp?: {
          getAPI?: () => {
            videoPlayer?: {
              getAllPlayerSessionIds?: () => string[];
              getVideoPlayerBySessionId?: (id: string) => NetflixVideoPlayer | undefined;
            };
          };
          getState?: () => {
            videoPlayer?: {
              playbackStateBySessionId?: Record<string, { movieId?: string | number }>;
              videoMetadata?: Record<string, unknown>;
            };
          };
        };
      };
    };
    falcorCache?: {
      videos?: Record<string, Record<string, unknown>>;
    };
    reactContext?: {
      models?: {
        falcorCache?: {
          videos?: Record<string, Record<string, unknown>>;
        };
      };
    };
  };
}

interface NetflixVideoPlayer {
  seek?: (timeMs: number) => void;
  getMovieId?: () => string | number | undefined;
  getTimedTextTrack?: () => { bcp47?: string; isNoneTrack?: boolean; trackType?: string } | undefined;
}

const win = window as BridgeWindow;

if (!win.__crazyForSubsBridgeInstalled) {
  win.__crazyForSubsBridgeInstalled = true;

  let cachedVideoId: string | null = null;
  let cachedCues: SubtitleCue[] = [];
  let lastSubtitleFormat: 'ttml' | 'stpp' | 'webvtt' | null = null;
  let lastSubtitleUrl: string | null = null;
  const cachedMetadataByVideoId = new Map<string, Partial<NetflixBridgeMetadata>>();
  const MAX_SUBTITLE_BINARY_BYTES = 512_000;

  const postToContent = (message: BridgeToContentMessage): void => {
    try {
      window.postMessage(message, '*');
    } catch {
      // Ignore postMessage failures during page teardown
    }
  };

  const getVideoIdFromUrl = (): string | null => {
    const match = window.location.pathname.match(/\/watch\/(\d+)/);
    return match ? match[1] : null;
  };

  const getActiveVideoPlayer = (): NetflixVideoPlayer | null => {
    try {
      const api = win.netflix?.appContext?.state?.playerApp?.getAPI?.();
      const videoPlayer = api?.videoPlayer;
      if (!videoPlayer?.getAllPlayerSessionIds || !videoPlayer.getVideoPlayerBySessionId) {
        return null;
      }
      const sessionIds = videoPlayer.getAllPlayerSessionIds();
      if (!sessionIds || sessionIds.length === 0) {
        return null;
      }
      const preferred =
        sessionIds.find((id) => id.includes('watch')) ?? sessionIds[sessionIds.length - 1];
      return videoPlayer.getVideoPlayerBySessionId(preferred) ?? null;
    } catch {
      return null;
    }
  };

  const extractStringValue = (node: unknown): string | null => {
    if (typeof node === 'string' && node.trim()) {
      return node.trim();
    }
    if (typeof node === 'object' && node !== null && 'value' in node) {
      const val = (node as { value?: unknown }).value;
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    return null;
  };

  const extractNumberValue = (node: unknown): number | null => {
    if (typeof node === 'number' && Number.isFinite(node)) {
      return node;
    }
    if (typeof node === 'object' && node !== null && 'value' in node) {
      const val = (node as { value?: unknown }).value;
      if (typeof val === 'number' && Number.isFinite(val)) {
        return val;
      }
    }
    return null;
  };

  const readTrackStatus = (): { enabled: boolean | null; language: string | null } => {
    const player = getActiveVideoPlayer();
    if (!player?.getTimedTextTrack) {
      return { enabled: null, language: null };
    }
    try {
      const track = player.getTimedTextTrack();
      if (!track) {
        return { enabled: false, language: null };
      }
      const isNone = Boolean(track.isNoneTrack) || track.trackType === 'NONE';
      const lang = typeof track.bcp47 === 'string' ? track.bcp47 : null;
      return { enabled: !isNone, language: lang };
    } catch {
      return { enabled: null, language: null };
    }
  };

  const readFromFalcor = (
    videos: Record<string, Record<string, unknown>> | undefined,
    videoId: string,
  ): Partial<NetflixBridgeMetadata> | null => {
    if (!videos) {
      return null;
    }
    const videoNode = videos[videoId];
    if (!videoNode) {
      return null;
    }

    let episodeTitle = extractStringValue(videoNode.title);
    const summary = videoNode.summary as Record<string, unknown> | undefined;
    if (!episodeTitle && summary) {
      episodeTitle = extractStringValue(summary.title);
    }

    const episode =
      extractNumberValue(videoNode.episode) ??
      extractNumberValue(videoNode.episodeNumber ?? null);
    let season =
      extractNumberValue(videoNode.season) ??
      extractNumberValue(videoNode.seasonNumber ?? null);

    let showTitle: string | null = null;
    const ancestor = videoNode.ancestor ?? videoNode.show;
    if (ancestor && typeof ancestor === 'object' && 'value' in ancestor) {
      const refPath = (ancestor as { value?: unknown }).value;
      if (Array.isArray(refPath) && refPath[0] === 'videos' && refPath[1]) {
        const showNode = videos[String(refPath[1])];
        showTitle = extractStringValue(showNode?.title);
      }
    }

    const seasonRef = videoNode.season;
    if (season === null && seasonRef && typeof seasonRef === 'object' && 'value' in seasonRef) {
      const refPath = (seasonRef as { value?: unknown }).value;
      if (Array.isArray(refPath) && refPath[0] === 'videos' && refPath[1]) {
        const seasonNode = videos[String(refPath[1])];
        season =
          extractNumberValue(seasonNode?.number) ??
          extractNumberValue(seasonNode?.seq) ??
          extractNumberValue(seasonNode?.seasonNumber);
      }
    }

    if (showTitle === null && season === null && episode === null && episodeTitle === null) {
      return null;
    }
    return { videoId, showTitle, season, episode, episodeTitle };
  };

  const readMetadata = (): NetflixBridgeMetadata => {
    const player = getActiveVideoPlayer();
    let videoId: string | null = getVideoIdFromUrl();
    if (!videoId && player?.getMovieId) {
      try {
        const movieId = player.getMovieId();
        if (movieId !== undefined && movieId !== null) {
          videoId = String(movieId);
        }
      } catch {
        // Ignore player lookup errors
      }
    }

    let resolved: Partial<NetflixBridgeMetadata> | null = null;

    if (videoId) {
      // 1. Intercepted /metadata JSON cache
      resolved = cachedMetadataByVideoId.get(videoId) ?? null;

      // 2. Cadmium playerApp.getState().videoPlayer.videoMetadata
      if (!resolved || resolved.season === null || resolved.episode === null) {
        try {
          const videoMetadata =
            win.netflix?.appContext?.state?.playerApp?.getState?.()?.videoPlayer?.videoMetadata;
          const fromPlayerState = extractEpisodeFromVideoMetadata(videoMetadata, videoId);
          if (fromPlayerState) {
            resolved = {
              videoId,
              showTitle: resolved?.showTitle ?? fromPlayerState.showTitle ?? null,
              season: resolved?.season ?? fromPlayerState.season ?? null,
              episode: resolved?.episode ?? fromPlayerState.episode ?? null,
              episodeTitle: resolved?.episodeTitle ?? fromPlayerState.episodeTitle ?? null,
            };
          }
        } catch {
          // Ignore playerApp state errors
        }
      }

      // 3. Falcor cache fallback (app-level and reactContext)
      if (!resolved || resolved.season === null || resolved.episode === null) {
        try {
          const fromFalcor =
            readFromFalcor(win.netflix?.falcorCache?.videos, videoId) ??
            readFromFalcor(win.netflix?.reactContext?.models?.falcorCache?.videos, videoId);
          if (fromFalcor) {
            resolved = {
              videoId,
              showTitle: resolved?.showTitle ?? fromFalcor.showTitle ?? null,
              season: resolved?.season ?? fromFalcor.season ?? null,
              episode: resolved?.episode ?? fromFalcor.episode ?? null,
              episodeTitle: resolved?.episodeTitle ?? fromFalcor.episodeTitle ?? null,
            };
          }
        } catch {
          // Falcor cache layout can vary across Netflix builds
        }
      }
    }

    const trackStatus = readTrackStatus();
    return {
      videoId,
      showTitle: resolved?.showTitle ?? null,
      season: resolved?.season ?? null,
      episode: resolved?.episode ?? null,
      episodeTitle: resolved?.episodeTitle ?? null,
      subtitlesEnabled: trackStatus.enabled,
      subtitleLanguage: trackStatus.language,
    };
  };

  const emitMetadataAndStatus = (): void => {
    const metadata = readMetadata();
    postToContent({
      source: BRIDGE_SOURCE,
      type: 'METADATA_RESPONSE',
      metadata,
    });
    postToContent({
      source: BRIDGE_SOURCE,
      type: 'SUBTITLE_TRACK_STATUS',
      enabled: metadata.subtitlesEnabled,
      language: metadata.subtitleLanguage,
    });
  };

  const cacheMetadataObject = (parsed: unknown): void => {
    const indexed = indexAllEpisodesFromMetadata(parsed);
    if (indexed.length === 0) {
      return;
    }

    for (const entry of indexed) {
      cachedMetadataByVideoId.set(entry.videoId, entry);
    }

    const currentVideoId = getVideoIdFromUrl();
    if (currentVideoId && cachedMetadataByVideoId.has(currentVideoId)) {
      emitMetadataAndStatus();
    }
  };

  const inspectPotentialMetadataJson = (text: string, url: string): void => {
    if (!text || text.length < 40) {
      return;
    }
    const isCandidate =
      /\/metadata\b/i.test(url) || (text.includes('"seasons"') && text.includes('"episodes"'));
    if (!isCandidate) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }

    cacheMetadataObject(parsed);
  };

  const mergeCues = (existing: SubtitleCue[], incoming: SubtitleCue[]): SubtitleCue[] => {
    const seen = new Set<string>();
    const merged: SubtitleCue[] = [];
    for (const cue of [...existing, ...incoming]) {
      const key = `${cue.startTime}:${cue.endTime}:${cue.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(cue);
      }
    }
    merged.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
    return merged;
  };

  const publishCues = (
    cues: SubtitleCue[],
    format: 'ttml' | 'stpp' | 'webvtt',
    url: string,
  ): void => {
    if (cues.length === 0) {
      return;
    }
    const videoId = getVideoIdFromUrl();
    if (videoId === cachedVideoId && cachedCues.length > 0) {
      // Ignore pre-fetched next-episode subtitle payloads whose cues overlap our current
      // episode's timestamps with unrelated dialogue.
      if (isConflictingSubtitleTrack(cachedCues, cues)) {
        return;
      }
      const merged = mergeCues(cachedCues, cues);
      if (merged.length === cachedCues.length) {
        return;
      }
      cachedCues = merged;
    } else {
      cachedVideoId = videoId;
      cachedCues = cues;
    }
    lastSubtitleFormat = format;
    lastSubtitleUrl = url.slice(0, 140);

    postToContent({
      source: BRIDGE_SOURCE,
      type: 'TTML_CUES',
      videoId,
      cues: cachedCues,
    });
  };

  const inspectPotentialSubtitleText = (
    text: string,
    url: string,
    formatHint: 'ttml' | 'stpp' = 'ttml',
  ): void => {
    if (!text || text.length < 40) {
      return;
    }

    if (/^\uFEFF?\s*WEBVTT\b/i.test(text)) {
      const cues = parseWebVtt(text);
      publishCues(cues, 'webvtt', url);
      return;
    }

    const looksLikeTtml =
      /<(?:[a-z0-9_-]+:)?tt\b/i.test(text) ||
      (/timedtext|nflxvideo|subtitle/i.test(url) && /<(?:[a-z0-9_-]+:)?p\s+[^>]*begin=/i.test(text));
    if (!looksLikeTtml) {
      return;
    }
    if (!isEnglishTtml(text)) {
      return;
    }
    const cues = parseTtml(text);
    publishCues(cues, formatHint, url);
  };

  const inspectPotentialSubtitleBuffer = (buffer: ArrayBuffer, url: string): void => {
    if (!buffer || buffer.byteLength < 40 || buffer.byteLength > MAX_SUBTITLE_BINARY_BYTES) {
      return;
    }

    const docs = extractTtmlDocumentsFromBinary(buffer);
    if (docs.length > 0) {
      const collected: SubtitleCue[] = [];
      const firstByte = firstNonWhitespaceByte(buffer);
      const format: 'ttml' | 'stpp' = firstByte === 0x3c || firstByte === 0xef ? 'ttml' : 'stpp';
      for (const doc of docs) {
        if (!isEnglishTtml(doc)) {
          continue;
        }
        collected.push(...parseTtml(doc));
      }
      if (collected.length > 0) {
        publishCues(collected, format, url);
      }
      return;
    }

    // Fast header-only check for WebVTT delivered as ArrayBuffer (avoids full-buffer decode on media chunks)
    const headerSlice = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 32));
    const headerText = new TextDecoder('utf-8', { fatal: false }).decode(headerSlice);
    if (/^\uFEFF?\s*WEBVTT\b/i.test(headerText)) {
      const decoded = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
      publishCues(parseWebVtt(decoded), 'webvtt', url);
    }
  };

  const firstNonWhitespaceByte = (buffer: ArrayBuffer): number => {
    const view = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 64));
    for (let i = 0; i < view.length; i += 1) {
      const b = view[i];
      if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
        return b;
      }
    }
    return -1;
  };

  win.__crazyForSubsDebug = () => ({
    videoId: getVideoIdFromUrl(),
    cachedVideoId,
    cachedCuesCount: cachedCues.length,
    lastSubtitleFormat,
    lastSubtitleUrl,
    metadata: readMetadata(),
  });

  // Intercept window.fetch safely without disrupting Netflix requests
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await originalFetch(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const contentType = response.headers.get('content-type') ?? '';
      const isIgnoredMediaOrAsset =
        /^(?:video|audio|image|font)\//i.test(contentType) ||
        /javascript|text\/css|text\/html/i.test(contentType);
      if (isIgnoredMediaOrAsset) {
        return response;
      }
      const contentLength = Number.parseInt(response.headers.get('content-length') ?? '0', 10);
      const isSmallEnoughForSubs =
        !Number.isFinite(contentLength) || contentLength === 0 || contentLength <= MAX_SUBTITLE_BINARY_BYTES;
      const maybeSubtitle =
        isSmallEnoughForSubs &&
        (/xml|ttml|dfxp|vtt|text/i.test(contentType) || /timedtext|nflxvideo|\?o=/i.test(url));
      const maybeMetadata = /\/metadata\b/i.test(url) || /json/i.test(contentType);

      if ((maybeSubtitle || maybeMetadata) && response.ok) {
        const cloned = response.clone();
        if (maybeMetadata) {
          const text = await cloned.text();
          inspectPotentialMetadataJson(text, url);
          if (maybeSubtitle) {
            inspectPotentialSubtitleText(text, url);
          }
        } else if (maybeSubtitle) {
          const buffer = await cloned.arrayBuffer();
          inspectPotentialSubtitleBuffer(buffer, url);
        }
      }
    } catch {
      // Never interfere with Netflix's own fetch lifecycle
    }
    return response;
  };

  // Intercept XMLHttpRequest safely (text, json, arraybuffer/stpp, blob, document)
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest & { __cfsUrl?: string },
    method: string,
    url: string | URL,
    async: boolean = true,
    username?: string | null,
    password?: string | null,
  ): void {
    this.__cfsUrl = typeof url === 'string' ? url : url.href;
    return originalOpen.call(this, method, url, async, username, password);
  };

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest & { __cfsUrl?: string },
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    this.addEventListener('load', () => {
      try {
        const url = this.__cfsUrl ?? '';
        if (this.responseType === 'json' && this.response) {
          cacheMetadataObject(this.response);
          return;
        }
        if (this.responseType === 'document' && this.responseXML) {
          const serialized = new XMLSerializer().serializeToString(this.responseXML);
          inspectPotentialSubtitleText(serialized, url);
          return;
        }
        if (this.responseType === '' || this.responseType === 'text') {
          inspectPotentialSubtitleText(this.responseText, url);
          inspectPotentialMetadataJson(this.responseText, url);
          return;
        }
        if (
          this.responseType === 'arraybuffer' &&
          this.response instanceof ArrayBuffer &&
          this.response.byteLength >= 40
        ) {
          if (this.response.byteLength <= MAX_SUBTITLE_BINARY_BYTES) {
            inspectPotentialSubtitleBuffer(this.response, url);
          }
          if (this.response.byteLength <= 4_000_000 && /\/metadata\b/i.test(url)) {
            const firstByte = firstNonWhitespaceByte(this.response);
            if (firstByte === 0x7b) {
              const decoded = new TextDecoder('utf-8').decode(this.response);
              inspectPotentialMetadataJson(decoded, url);
            }
          }
          return;
        }
        if (
          this.responseType === 'blob' &&
          this.response instanceof Blob &&
          this.response.size >= 40 &&
          this.response.size <= MAX_SUBTITLE_BINARY_BYTES &&
          /timedtext|nflxvideo|subtitle|\?o=/i.test(url)
        ) {
          void (async () => {
            try {
              const buffer = await this.response.arrayBuffer();
              inspectPotentialSubtitleBuffer(buffer, url);
            } catch {
              // Ignore blob decode errors
            }
          })();
        }
      } catch {
        // Ignore XHR inspection errors
      }
    });
    return originalSend.call(this, body);
  };

  // Handle commands from the isolated content script
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || !isContentToBridgeMessage(event.data)) {
      return;
    }

    const msg = event.data;
    if (msg.type === 'SEEK_REQUEST') {
      let ok = false;
      try {
        const player = getActiveVideoPlayer();
        if (player?.seek) {
          player.seek(Math.max(0, Math.round(msg.timeMs)));
          ok = true;
        }
      } catch {
        ok = false;
      }
      postToContent({
        source: BRIDGE_SOURCE,
        type: 'SEEK_RESULT',
        requestId: msg.requestId,
        ok,
      });
      return;
    }

    if (msg.type === 'METADATA_REQUEST') {
      const metadata = readMetadata();
      postToContent({
        source: BRIDGE_SOURCE,
        type: 'METADATA_RESPONSE',
        metadata,
      });
      postToContent({
        source: BRIDGE_SOURCE,
        type: 'SUBTITLE_TRACK_STATUS',
        enabled: metadata.subtitlesEnabled,
        language: metadata.subtitleLanguage,
      });

      if (
        msg.includeCues &&
        cachedCues.length > 0 &&
        (!metadata.videoId || !cachedVideoId || metadata.videoId === cachedVideoId)
      ) {
        postToContent({
          source: BRIDGE_SOURCE,
          type: 'TTML_CUES',
          videoId: cachedVideoId,
          cues: cachedCues,
        });
      }
    }
  });
}
