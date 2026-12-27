export type EpisodePart = 1 | 2;

export type ExtensionMode = 'practice' | 'watch' | 'off';

export interface EpisodeRef {
  episodeId: string;
  season: number;
  episode: number;
  title: string;
  url: string;
  part?: EpisodePart;
}

export interface TranscriptLine {
  index: number;
  speaker: string | null;
  text: string;
}

export interface SubtitleCue {
  /** Start timestamp in milliseconds. */
  startTime: number;
  /** End timestamp in milliseconds. */
  endTime: number;
  text: string;
}

export interface PracticeFragment {
  id: string;
  /** Start timestamp in milliseconds. */
  startTime: number;
  /** End timestamp in milliseconds. */
  endTime: number;
  netflixText: string;
  startLineIndex: number | null;
  endLineIndex: number | null;
  isFallback: boolean;
}

export const PLAYBACK_RATES = [0.75, 0.85, 0.9, 1] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

export const MIN_END_BUFFER_MS = 0;
export const MAX_END_BUFFER_MS = 600;

export interface Settings {
  mode: ExtensionMode;
  practiceEnabled: boolean;
  hideText: boolean;
  autoPause: boolean;
  showSpeaker: boolean;
  showOverlay: boolean;
  playbackRate: number;
  endBufferMs: number;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  mode: 'practice',
  practiceEnabled: true,
  hideText: true,
  autoPause: true,
  showSpeaker: false,
  showOverlay: true,
  playbackRate: 1,
  endBufferMs: 200,
});

export type SyncStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'missing_subtitles'
  | 'not_friends'
  | 'error';

export interface CachedTranscript {
  episodeId: string;
  title: string;
  lines: TranscriptLine[];
  fetchedAt: number;
  lastAccessedAt: number;
  parserVersion?: number;
}

export interface PracticeSnapshot {
  status: SyncStatus;
  errorMessage: string | null;
  episode: EpisodeRef | null;
  settings: Settings;
  totalLines: number;
  totalFragments: number;
  currentFragmentIndex: number;
  currentFragment: PracticeFragment | null;
  displayLines: TranscriptLine[];
  activeDisplayLines: TranscriptLine[];
  isRevealed: boolean;
  isPaused: boolean;
  isFullTrackLoaded: boolean;
  isFragmentActiveNow: boolean;
}

export function isExtensionMode(value: unknown): value is ExtensionMode {
  return value === 'practice' || value === 'watch' || value === 'off';
}

export function formatEpisodeId(season: number, episode: number): string {
  const s = String(Math.max(0, Math.trunc(season))).padStart(2, '0');
  const e = String(Math.max(0, Math.trunc(episode))).padStart(2, '0');
  return `S${s}E${e}`;
}

export function clampEndBufferMs(ms: number): number {
  if (!Number.isFinite(ms)) {
    return DEFAULT_SETTINGS.endBufferMs;
  }
  return Math.min(MAX_END_BUFFER_MS, Math.max(MIN_END_BUFFER_MS, Math.round(ms)));
}

export function normalizeSettings(partial?: Partial<Settings> | null): Settings {
  const rawRate = partial?.playbackRate;
  const playbackRate =
    typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0 && rawRate <= 2
      ? rawRate
      : DEFAULT_SETTINGS.playbackRate;

  let mode: ExtensionMode = DEFAULT_SETTINGS.mode;
  if (isExtensionMode(partial?.mode)) {
    mode = partial.mode;
  } else if (typeof partial?.practiceEnabled === 'boolean') {
    mode = partial.practiceEnabled ? 'practice' : 'off';
  }

  return {
    mode,
    practiceEnabled: mode === 'practice',
    hideText:
      typeof partial?.hideText === 'boolean'
        ? partial.hideText
        : DEFAULT_SETTINGS.hideText,
    autoPause:
      typeof partial?.autoPause === 'boolean'
        ? partial.autoPause
        : DEFAULT_SETTINGS.autoPause,
    showSpeaker:
      typeof partial?.showSpeaker === 'boolean'
        ? partial.showSpeaker
        : DEFAULT_SETTINGS.showSpeaker,
    showOverlay:
      typeof partial?.showOverlay === 'boolean'
        ? partial.showOverlay
        : DEFAULT_SETTINGS.showOverlay,
    playbackRate,
    endBufferMs:
      typeof partial?.endBufferMs === 'number'
        ? clampEndBufferMs(partial.endBufferMs)
        : DEFAULT_SETTINGS.endBufferMs,
  };
}
