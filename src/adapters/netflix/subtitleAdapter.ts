import type {
  SubtitleSourcePort,
  SubtitleTrackAvailability,
  Unsubscribe,
} from '../../application/ports';
import type { SubtitleCue } from '../../domain/models';
import { isBridgeMessage } from './bridgeProtocol';

const HIDE_STYLE_ID = 'crazyforsubs-hide-subs';
const HIDE_SUBTITLES_CSS = `
.player-timedtext,
[data-uia="player-timedtext"],
.player-timedtext-text-container {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
`;

function extractTimedTextFromContainers(): string {
  const containers = document.querySelectorAll('[data-uia="player-timedtext"], .player-timedtext');
  if (containers.length === 0) {
    return '';
  }

  const seen = new Set<string>();
  const parts: string[] = [];

  for (const container of containers) {
    const blockNodes = container.querySelectorAll('.player-timedtext-text-container');
    const targets = blockNodes.length > 0 ? [...blockNodes] : [container];

    for (const node of targets) {
      const clone = node.cloneNode(true) as Element;
      for (const br of clone.querySelectorAll('br')) {
        br.replaceWith(' ');
      }
      const piece = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (piece && !seen.has(piece)) {
        seen.add(piece);
        parts.push(piece);
      }
    }
  }

  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

const MISSING_SUBTITLES_DELAY_MS = 5000;
const DOM_POLL_INTERVAL_MS = 150;
const DOM_MUTATION_DEBOUNCE_MS = 100;

function computeCuesSignature(videoId: string | null, cues: readonly SubtitleCue[]): string {
  if (cues.length === 0) {
    return `${videoId ?? ''}:0`;
  }
  const first = cues[0];
  const last = cues[cues.length - 1];
  return `${videoId ?? ''}:${cues.length}:${first.startTime}:${last.startTime}:${last.endTime}`;
}

export class NetflixSubtitleAdapter implements SubtitleSourcePort {
  private hasFullTrack = false;
  private hasSeenAnyCue = false;
  private lastLiveText = '';
  private lastFullTrackSignature = '';
  private hidden = false;
  private missingCheckTimer: number | null = null;
  private domPollTimer: number | null = null;
  private domDebounceTimer: number | null = null;
  private isObservingDom = false;

  private readonly fullTrackHandlers = new Set<(cues: SubtitleCue[]) => void>();
  private readonly liveCueHandlers = new Set<(cue: SubtitleCue | null) => void>();
  private readonly statusHandlers = new Set<(status: SubtitleTrackAvailability) => void>();

  private readonly domObserver: MutationObserver;

  private readonly handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || !isBridgeMessage(event.data)) {
      return;
    }

    const msg = event.data;
    if (msg.type === 'TTML_CUES') {
      if (msg.cues.length > 0) {
        const signature = computeCuesSignature(msg.videoId, msg.cues);
        if (signature === this.lastFullTrackSignature) {
          return;
        }
        this.lastFullTrackSignature = signature;
        this.hasFullTrack = true;
        this.hasSeenAnyCue = true;
        this.stopDomFallback();
        this.clearMissingTimer();
        this.emitStatus('available');
        for (const handler of this.fullTrackHandlers) {
          handler(msg.cues);
        }
      }
      return;
    }

    if (msg.type === 'SUBTITLE_TRACK_STATUS') {
      const isEnglish = msg.language ? /^en(?:[-_]|$)/i.test(msg.language) : true;
      if (msg.enabled === false || (msg.enabled === true && msg.language && !isEnglish)) {
        this.emitStatus('missing');
      } else if (msg.enabled === true && isEnglish) {
        this.emitStatus('available');
      }
    }
  };

  constructor() {
    window.addEventListener('message', this.handleWindowMessage);

    this.domObserver = new MutationObserver(() => {
      this.scheduleDomMutationCheck();
    });

    this.startDomFallback();
    this.scheduleMissingSubtitlesCheck();
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    const existing = document.getElementById(HIDE_STYLE_ID);

    if (hidden) {
      if (existing) {
        return;
      }
      const style = document.createElement('style');
      style.id = HIDE_STYLE_ID;
      style.textContent = HIDE_SUBTITLES_CSS;
      (document.head ?? document.documentElement).appendChild(style);
    } else if (existing) {
      existing.remove();
    }
  }

  resetForNewEpisode(): void {
    this.hasFullTrack = false;
    this.hasSeenAnyCue = false;
    this.lastLiveText = '';
    this.lastFullTrackSignature = '';
    this.setHidden(this.hidden);
    this.startDomFallback();
    this.scheduleMissingSubtitlesCheck();
  }

  onFullTrack(handler: (cues: SubtitleCue[]) => void): Unsubscribe {
    this.fullTrackHandlers.add(handler);
    return () => {
      this.fullTrackHandlers.delete(handler);
    };
  }

  onLiveCue(handler: (cue: SubtitleCue | null) => void): Unsubscribe {
    this.liveCueHandlers.add(handler);
    return () => {
      this.liveCueHandlers.delete(handler);
    };
  }

  onSubtitlesStatus(handler: (status: SubtitleTrackAvailability) => void): Unsubscribe {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  dispose(): void {
    window.removeEventListener('message', this.handleWindowMessage);
    this.stopDomFallback();
    this.clearMissingTimer();
    const existing = document.getElementById(HIDE_STYLE_ID);
    existing?.remove();
    this.fullTrackHandlers.clear();
    this.liveCueHandlers.clear();
    this.statusHandlers.clear();
  }

  private startDomFallback(): void {
    if (!this.isObservingDom && document.documentElement) {
      this.domObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      this.isObservingDom = true;
    }
    if (this.domPollTimer === null) {
      this.domPollTimer = window.setInterval(() => {
        if (this.hasFullTrack) {
          this.stopDomFallback();
          return;
        }
        const video = document.querySelector<HTMLVideoElement>('video');
        if (video && !video.paused) {
          this.handleDomMutation();
        }
      }, DOM_POLL_INTERVAL_MS);
    }
  }

  private stopDomFallback(): void {
    if (this.domDebounceTimer !== null) {
      window.clearTimeout(this.domDebounceTimer);
      this.domDebounceTimer = null;
    }
    if (this.isObservingDom) {
      this.domObserver.disconnect();
      this.isObservingDom = false;
    }
    if (this.domPollTimer !== null) {
      window.clearInterval(this.domPollTimer);
      this.domPollTimer = null;
    }
  }

  private scheduleDomMutationCheck(): void {
    if (this.hasFullTrack || this.domDebounceTimer !== null) {
      return;
    }
    this.domDebounceTimer = window.setTimeout(() => {
      this.domDebounceTimer = null;
      this.handleDomMutation();
    }, DOM_MUTATION_DEBOUNCE_MS);
  }

  private scheduleMissingSubtitlesCheck(): void {
    this.clearMissingTimer();
    this.missingCheckTimer = window.setTimeout(() => {
      const video = document.querySelector<HTMLVideoElement>('video');
      if (
        !this.hasFullTrack &&
        !this.hasSeenAnyCue &&
        video &&
        !video.paused &&
        video.currentTime > 3
      ) {
        this.emitStatus('missing');
      }
    }, MISSING_SUBTITLES_DELAY_MS);
  }

  private clearMissingTimer(): void {
    if (this.missingCheckTimer !== null) {
      window.clearTimeout(this.missingCheckTimer);
      this.missingCheckTimer = null;
    }
  }

  private handleDomMutation(): void {
    if (this.hasFullTrack) {
      return;
    }

    const rawText = extractTimedTextFromContainers();
    if (!rawText) {
      if (this.lastLiveText) {
        this.lastLiveText = '';
        for (const handler of this.liveCueHandlers) {
          handler(null);
        }
      }
      return;
    }

    if (rawText === this.lastLiveText) {
      return;
    }

    this.lastLiveText = rawText;
    this.hasSeenAnyCue = true;
    this.clearMissingTimer();
    this.emitStatus('available');

    const video = document.querySelector<HTMLVideoElement>('video');
    const nowMs = video ? Math.round(video.currentTime * 1000) : 0;
    const cue: SubtitleCue = {
      startTime: nowMs,
      endTime: nowMs + 2500,
      text: rawText,
    };

    for (const handler of this.liveCueHandlers) {
      handler(cue);
    }
  }

  private emitStatus(status: SubtitleTrackAvailability): void {
    for (const handler of this.statusHandlers) {
      handler(status);
    }
  }
}
