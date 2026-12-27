import type {
  CachedTranscript,
  EpisodeRef,
  Settings,
  SubtitleCue,
} from '../domain/models';

export interface TranscriptRepository {
  fetchEpisodeHtml(episode: EpisodeRef): Promise<string>;
}

export interface StoragePort {
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  getTranscript(episodeId: string): Promise<CachedTranscript | null>;
  saveTranscript(entry: CachedTranscript): Promise<void>;
  deleteTranscript(episodeId: string): Promise<void>;
  listTranscriptIndex(): Promise<Array<{ episodeId: string; lastAccessedAt: number }>>;
}

export type Unsubscribe = () => void;

export interface PlayerPort {
  getCurrentTimeMs(): number;
  isPaused(): boolean;
  play(): Promise<void>;
  pause(): void;
  seek(timeMs: number): Promise<void>;
  setPlaybackRate(rate: number): void;
  onTimeUpdate(handler: (timeMs: number) => void): Unsubscribe;
  onPlayStateChange(handler: (isPaused: boolean) => void): Unsubscribe;
}

export type SubtitleTrackAvailability = 'unknown' | 'available' | 'missing';

export interface SubtitleSourcePort {
  setHidden(hidden: boolean): void;
  onFullTrack(handler: (cues: SubtitleCue[]) => void): Unsubscribe;
  onLiveCue(handler: (cue: SubtitleCue | null) => void): Unsubscribe;
  onSubtitlesStatus(handler: (status: SubtitleTrackAvailability) => void): Unsubscribe;
}
