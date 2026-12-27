import type { PlayerPort, Unsubscribe } from '../../application/ports';
import {
  CONTENT_SOURCE,
  isBridgeMessage,
  type ContentToBridgeMessage,
} from './bridgeProtocol';

const BRIDGE_SEEK_TIMEOUT_MS = 250;
const VIDEO_POLL_INTERVAL_MS = 500;
const RAF_EMIT_MIN_DELTA_MS = 30;

export class NetflixPlayerAdapter implements PlayerPort {
  private video: HTMLVideoElement | null = null;
  private playbackRate = 1;
  private seekCounter = 0;
  private rafId: number | null = null;
  private lastEmittedTimeMs = -1;

  private readonly timeHandlers = new Set<(timeMs: number) => void>();
  private readonly playStateHandlers = new Set<(isPaused: boolean) => void>();
  private readonly pendingSeeks = new Map<string, (ok: boolean) => void>();

  private readonly observer: MutationObserver;
  private readonly pollTimer: number;

  private readonly emitTime = (force: boolean): void => {
    const ms = this.getCurrentTimeMs();
    if (!force && Math.abs(ms - this.lastEmittedTimeMs) < RAF_EMIT_MIN_DELTA_MS) {
      return;
    }
    this.lastEmittedTimeMs = ms;
    for (const handler of this.timeHandlers) {
      handler(ms);
    }
  };

  private readonly handleTimeUpdate = (): void => {
    this.emitTime(true);
  };

  private readonly handleSeeked = (): void => {
    this.emitTime(true);
  };

  private readonly tickRaf = (): void => {
    this.rafId = null;
    if (!this.video || this.video.paused) {
      return;
    }
    this.emitTime(false);
    this.rafId = window.requestAnimationFrame(this.tickRaf);
  };

  private readonly startRaf = (): void => {
    if (this.rafId !== null || !this.video || this.video.paused) {
      return;
    }
    this.rafId = window.requestAnimationFrame(this.tickRaf);
  };

  private readonly stopRaf = (): void => {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  };

  private readonly handlePlayState = (): void => {
    const paused = this.isPaused();
    if (paused) {
      this.stopRaf();
    } else {
      this.startRaf();
    }
    for (const handler of this.playStateHandlers) {
      handler(paused);
    }
  };

  private readonly handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || !isBridgeMessage(event.data)) {
      return;
    }
    if (event.data.type === 'SEEK_RESULT') {
      const resolve = this.pendingSeeks.get(event.data.requestId);
      if (resolve) {
        this.pendingSeeks.delete(event.data.requestId);
        resolve(event.data.ok);
      }
    }
  };

  constructor() {
    window.addEventListener('message', this.handleWindowMessage);
    this.attachVideoIfChanged();

    this.observer = new MutationObserver(() => {
      this.attachVideoIfChanged();
    });
    if (document.documentElement) {
      this.observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    this.pollTimer = window.setInterval(() => {
      this.attachVideoIfChanged();
    }, VIDEO_POLL_INTERVAL_MS);
  }

  getCurrentTimeMs(): number {
    this.attachVideoIfChanged();
    const current = this.video?.currentTime ?? 0;
    return Number.isFinite(current) ? Math.round(current * 1000) : 0;
  }

  isPaused(): boolean {
    this.attachVideoIfChanged();
    return this.video ? this.video.paused : true;
  }

  async play(): Promise<void> {
    this.attachVideoIfChanged();
    if (!this.video) {
      return;
    }
    try {
      await this.video.play();
    } catch {
      // Autoplay/policy errors are ignored gracefully
    }
  }

  pause(): void {
    this.attachVideoIfChanged();
    this.video?.pause();
  }

  async seek(timeMs: number): Promise<void> {
    const targetMs = Math.max(0, Math.round(timeMs));
    const ok = await this.seekViaBridge(targetMs);
    if (!ok) {
      this.attachVideoIfChanged();
      if (this.video) {
        this.video.currentTime = targetMs / 1000;
      }
    }
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    this.attachVideoIfChanged();
    if (this.video && this.video.playbackRate !== rate) {
      this.video.playbackRate = rate;
    }
  }

  onTimeUpdate(handler: (timeMs: number) => void): Unsubscribe {
    this.timeHandlers.add(handler);
    return () => {
      this.timeHandlers.delete(handler);
    };
  }

  onPlayStateChange(handler: (isPaused: boolean) => void): Unsubscribe {
    this.playStateHandlers.add(handler);
    return () => {
      this.playStateHandlers.delete(handler);
    };
  }

  dispose(): void {
    window.removeEventListener('message', this.handleWindowMessage);
    window.clearInterval(this.pollTimer);
    this.observer.disconnect();
    this.detachVideo();
    this.pendingSeeks.clear();
    this.timeHandlers.clear();
    this.playStateHandlers.clear();
  }

  private seekViaBridge(timeMs: number): Promise<boolean> {
    this.seekCounter += 1;
    const requestId = `cfs-seek-${Date.now()}-${this.seekCounter}`;

    return new Promise<boolean>((resolve) => {
      const timeoutId = window.setTimeout(() => {
        if (this.pendingSeeks.delete(requestId)) {
          resolve(false);
        }
      }, BRIDGE_SEEK_TIMEOUT_MS);

      this.pendingSeeks.set(requestId, (ok) => {
        window.clearTimeout(timeoutId);
        resolve(ok);
      });

      const message: ContentToBridgeMessage = {
        source: CONTENT_SOURCE,
        type: 'SEEK_REQUEST',
        requestId,
        timeMs,
      };
      window.postMessage(message, '*');
    });
  }

  private attachVideoIfChanged(): void {
    const candidate = document.querySelector<HTMLVideoElement>('video');
    if (candidate === this.video) {
      if (this.video && this.video.playbackRate !== this.playbackRate) {
        this.video.playbackRate = this.playbackRate;
      }
      return;
    }

    this.detachVideo();
    this.video = candidate;
    if (!this.video) {
      return;
    }

    this.video.playbackRate = this.playbackRate;
    this.video.addEventListener('timeupdate', this.handleTimeUpdate);
    this.video.addEventListener('seeked', this.handleSeeked);
    this.video.addEventListener('play', this.handlePlayState);
    this.video.addEventListener('pause', this.handlePlayState);
    this.handlePlayState();
  }

  private detachVideo(): void {
    this.stopRaf();
    if (!this.video) {
      return;
    }
    this.video.removeEventListener('timeupdate', this.handleTimeUpdate);
    this.video.removeEventListener('seeked', this.handleSeeked);
    this.video.removeEventListener('play', this.handlePlayState);
    this.video.removeEventListener('pause', this.handlePlayState);
    this.video = null;
  }
}
