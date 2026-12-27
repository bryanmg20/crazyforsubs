import { alignFragments, alignSingleFragment, nudgeAnchor } from '../domain/fragmentAligner';
import {
  DEFAULT_SETTINGS,
  isExtensionMode,
  normalizeSettings,
  type EpisodeRef,
  type ExtensionMode,
  type PracticeFragment,
  type PracticeSnapshot,
  type Settings,
  type SubtitleCue,
  type SyncStatus,
  type TranscriptLine,
} from '../domain/models';
import { cleanNetflixCueText, groupCuesIntoFragments } from '../domain/sentenceGrouper';
import type {
  PlayerPort,
  SubtitleSourcePort,
  SubtitleTrackAvailability,
  Unsubscribe,
} from './ports';

const REPEAT_LEAD_IN_MS = 100;

export type SnapshotListener = (snapshot: PracticeSnapshot) => void;

export class PracticeController {
  private settings: Settings;
  private status: SyncStatus = 'idle';
  private errorMessage: string | null = null;
  private episode: EpisodeRef | null = null;
  private transcriptLines: TranscriptLine[] = [];
  private rawCues: SubtitleCue[] = [];
  private fragments: PracticeFragment[] = [];
  private currentFragmentIndex = -1;
  private isRevealed = false;
  private isPaused = true;
  private isFullTrackLoaded = false;
  private isFragmentActiveNow = false;
  private subtitlesAvailability: SubtitleTrackAvailability = 'unknown';

  private lastAutoPausedFragmentId: string | null = null;
  private livePointer = 0;
  private liveHistory: PracticeFragment[] = [];
  private liveHistoryCursor = -1;

  private readonly listeners = new Set<SnapshotListener>();
  private readonly unsubscribers: Unsubscribe[] = [];

  constructor(
    private readonly player: PlayerPort,
    private readonly subtitles: SubtitleSourcePort,
    initialSettings: Settings = { ...DEFAULT_SETTINGS },
  ) {
    this.settings = normalizeSettings(initialSettings);
    this.isPaused = player.isPaused();
    this.isRevealed = !this.settings.hideText;
    this.applyPracticeModeEffects();

    this.unsubscribers.push(
      this.player.onTimeUpdate((timeMs) => this.handleTimeUpdate(timeMs)),
      this.player.onPlayStateChange((paused) => this.handlePlayStateChange(paused)),
      this.subtitles.onFullTrack((cues) => this.handleFullTrack(cues)),
      this.subtitles.onLiveCue((cue) => this.handleLiveCue(cue)),
      this.subtitles.onSubtitlesStatus((availability) =>
        this.handleSubtitlesStatus(availability),
      ),
    );
  }

  subscribe(listener: SnapshotListener): Unsubscribe {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers.length = 0;
    this.listeners.clear();
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  getSnapshot(): PracticeSnapshot {
    const currentFragment = this.getCurrentFragment();
    const displayLines = this.resolveDisplayLines(currentFragment);
    const isRevealed =
      this.settings.mode === 'watch'
        ? true
        : this.settings.mode === 'off'
          ? false
          : this.settings.hideText
            ? this.isRevealed
            : true;

    return {
      status: this.status,
      errorMessage: this.errorMessage,
      episode: this.episode,
      settings: { ...this.settings },
      totalLines: this.transcriptLines.length,
      totalFragments: this.isFullTrackLoaded
        ? this.fragments.length
        : this.liveHistory.length,
      currentFragmentIndex: this.isFullTrackLoaded
        ? this.currentFragmentIndex
        : this.liveHistoryCursor,
      currentFragment,
      displayLines,
      isRevealed,
      isPaused: this.isPaused,
      isFullTrackLoaded: this.isFullTrackLoaded,
      isFragmentActiveNow: this.isFragmentActiveNow,
    };
  }

  setEpisodeLoading(episode: EpisodeRef | null): void {
    this.episode = episode;
    this.status = 'loading';
    this.errorMessage = null;
    this.emit();
  }

  setEpisodeData(episode: EpisodeRef, lines: TranscriptLine[]): void {
    const isNewEpisode = this.episode?.episodeId !== episode.episodeId;
    this.episode = episode;
    this.transcriptLines = lines;
    this.errorMessage = null;

    if (isNewEpisode) {
      this.livePointer = episode.part === 2 ? Math.floor(lines.length * 0.35) : 0;
      this.liveHistory = [];
      this.liveHistoryCursor = -1;
      this.lastAutoPausedFragmentId = null;
      this.isRevealed = !this.settings.hideText;
    }

    if (this.rawCues.length > 0) {
      this.rebuildFullTrackFragments();
    } else if (this.liveHistory.length > 0) {
      this.liveHistory = alignFragments(this.liveHistory, this.transcriptLines, {
        part: this.episode.part,
      });
    }

    this.status =
      this.subtitlesAvailability === 'missing' ? 'missing_subtitles' : 'ready';
    this.emit();
  }

  setEpisodeNotFriends(): void {
    this.episode = null;
    this.transcriptLines = [];
    this.rawCues = [];
    this.fragments = [];
    this.currentFragmentIndex = -1;
    this.liveHistory = [];
    this.liveHistoryCursor = -1;
    this.isFullTrackLoaded = false;
    this.status = 'not_friends';
    this.errorMessage = null;
    this.emit();
  }

  setEpisodeError(message: string): void {
    this.status = 'error';
    this.errorMessage = message;
    this.emit();
  }

  clearSubtitleTrack(): void {
    this.rawCues = [];
    this.fragments = [];
    this.currentFragmentIndex = -1;
    this.isFullTrackLoaded = false;
    this.isFragmentActiveNow = false;
    this.liveHistory = [];
    this.liveHistoryCursor = -1;
    this.lastAutoPausedFragmentId = null;
    this.emit();
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const prev = this.settings;
    const merged: Partial<Settings> = { ...prev, ...patch };

    if (isExtensionMode(patch.mode)) {
      merged.mode = patch.mode;
      merged.practiceEnabled = patch.mode === 'practice';
    } else if (typeof patch.practiceEnabled === 'boolean') {
      merged.mode = patch.practiceEnabled ? 'practice' : 'off';
      merged.practiceEnabled = patch.practiceEnabled;
    }

    this.settings = normalizeSettings(merged);

    if (prev.mode !== this.settings.mode) {
      this.applyPracticeModeEffects();
    } else if (
      this.settings.mode === 'practice' &&
      prev.playbackRate !== this.settings.playbackRate
    ) {
      this.player.setPlaybackRate(this.settings.playbackRate);
    }

    if (prev.hideText !== this.settings.hideText) {
      this.isRevealed = !this.settings.hideText;
    }

    this.emit();
    return this.getSettings();
  }

  setMode(mode: ExtensionMode): Settings {
    return this.updateSettings({ mode, practiceEnabled: mode === 'practice' });
  }

  setPracticeEnabled(enabled: boolean): Settings {
    return this.setMode(enabled ? 'practice' : 'off');
  }

  setPlaybackRate(rate: number): Settings {
    return this.updateSettings({ playbackRate: rate });
  }

  setEndBufferMs(ms: number): Settings {
    return this.updateSettings({ endBufferMs: ms });
  }

  toggleReveal(): void {
    if (!this.settings.hideText) {
      this.isRevealed = true;
    } else {
      this.isRevealed = !this.isRevealed;
    }
    this.emit();
  }

  async repeat(): Promise<void> {
    const current = this.getCurrentFragment();
    if (!current) {
      return;
    }

    this.lastAutoPausedFragmentId = null;
    const seekTarget = Math.max(0, current.startTime - REPEAT_LEAD_IN_MS);
    await this.player.seek(seekTarget);
    await this.player.play();
    this.isPaused = false;
    this.emit();
  }

  async next(): Promise<void> {
    if (this.settings.hideText) {
      this.isRevealed = false;
    }

    if (this.isFullTrackLoaded && this.fragments.length > 0) {
      const prevFragment = this.fragments[this.currentFragmentIndex];
      const nextIndex =
        this.currentFragmentIndex < 0
          ? 0
          : Math.min(this.fragments.length - 1, this.currentFragmentIndex + 1);

      if (!this.isPaused) {
        // Playing with full track loaded -> jump directly to the next fragment start
        this.lastAutoPausedFragmentId = null;
        const target = this.fragments[nextIndex];
        this.currentFragmentIndex = nextIndex;
        await this.player.seek(Math.max(0, target.startTime - REPEAT_LEAD_IN_MS));
        await this.player.play();
        this.isPaused = false;
        this.emit();
        return;
      }

      // Paused -> preserve lastAutoPausedFragmentId so crossing the silence gap
      // does not re-trigger auto-pause on the fragment we just left.
      this.lastAutoPausedFragmentId = prevFragment?.id ?? this.lastAutoPausedFragmentId;
      if (this.currentFragmentIndex < this.fragments.length - 1) {
        this.currentFragmentIndex = nextIndex;
      }
      await this.player.play();
      this.isPaused = false;
      this.emit();
      return;
    }

    // DOM-fallback mode: resume playback
    this.lastAutoPausedFragmentId = null;
    await this.player.play();
    this.isPaused = false;
    this.emit();
  }

  async previous(): Promise<void> {
    if (this.settings.hideText) {
      this.isRevealed = false;
    }
    this.lastAutoPausedFragmentId = null;

    if (this.isFullTrackLoaded && this.fragments.length > 0) {
      const targetIndex =
        this.currentFragmentIndex <= 0 ? 0 : this.currentFragmentIndex - 1;
      const target = this.fragments[targetIndex];
      this.currentFragmentIndex = targetIndex;
      await this.player.seek(Math.max(0, target.startTime - REPEAT_LEAD_IN_MS));
      await this.player.play();
      this.isPaused = false;
      this.emit();
      return;
    }

    // DOM-fallback history stack
    if (this.liveHistory.length === 0) {
      return;
    }
    const targetCursor =
      this.liveHistoryCursor <= 0 ? 0 : this.liveHistoryCursor - 1;
    const target = this.liveHistory[targetCursor];
    this.liveHistoryCursor = targetCursor;
    await this.player.seek(Math.max(0, target.startTime - REPEAT_LEAD_IN_MS));
    await this.player.play();
    this.isPaused = false;
    this.emit();
  }

  nudgeAlignment(delta: -1 | 1): void {
    if (this.transcriptLines.length === 0) {
      return;
    }

    if (this.isFullTrackLoaded && this.fragments.length > 0 && this.currentFragmentIndex >= 0) {
      this.fragments = nudgeAnchor(
        this.fragments,
        this.transcriptLines,
        this.currentFragmentIndex,
        delta,
        { part: this.episode?.part },
      );
      this.emit();
      return;
    }

    if (this.liveHistory.length > 0 && this.liveHistoryCursor >= 0) {
      const target = this.liveHistory[this.liveHistoryCursor];
      const base = target.startLineIndex ?? this.livePointer;
      const newStart = Math.max(0, Math.min(this.transcriptLines.length - 1, base + delta));
      this.liveHistory[this.liveHistoryCursor] = {
        ...target,
        startLineIndex: newStart,
        endLineIndex: newStart,
        isFallback: false,
      };
      this.livePointer = Math.min(this.transcriptLines.length - 1, newStart + 1);
      this.emit();
    }
  }

  private applyPracticeModeEffects(): void {
    if (this.settings.mode === 'practice') {
      this.subtitles.setHidden(true);
      this.player.setPlaybackRate(this.settings.playbackRate);
    } else if (this.settings.mode === 'watch') {
      this.subtitles.setHidden(true);
      this.player.setPlaybackRate(1);
    } else {
      this.subtitles.setHidden(false);
      this.player.setPlaybackRate(1);
    }
  }

  private handleSubtitlesStatus(availability: SubtitleTrackAvailability): void {
    this.subtitlesAvailability = availability;
    if (availability === 'missing' && this.episode) {
      this.status = 'missing_subtitles';
      this.emit();
    } else if (availability === 'available' && this.status === 'missing_subtitles') {
      this.status = this.episode ? 'ready' : 'idle';
      this.emit();
    }
  }

  private handleFullTrack(cues: SubtitleCue[]): void {
    this.rawCues = cues;
    if (cues.length === 0) {
      return;
    }

    this.subtitlesAvailability = 'available';
    this.rebuildFullTrackFragments();
    if (this.episode) {
      this.status = 'ready';
    }
    this.emit();
  }

  private rebuildFullTrackFragments(): void {
    const grouped = groupCuesIntoFragments(this.rawCues);
    this.fragments =
      this.transcriptLines.length > 0
        ? alignFragments(grouped, this.transcriptLines, { part: this.episode?.part })
        : grouped;
    this.isFullTrackLoaded = this.fragments.length > 0;
    this.syncCurrentFragmentToTime(this.player.getCurrentTimeMs());
  }

  private handleLiveCue(cue: SubtitleCue | null): void {
    if (this.isFullTrackLoaded) {
      return;
    }

    if (!cue) {
      if (this.isFragmentActiveNow) {
        this.isFragmentActiveNow = false;
        this.emit();
      }
      return;
    }

    const cleaned = cleanNetflixCueText(cue.text);
    if (!cleaned) {
      return;
    }

    this.isFragmentActiveNow = true;
    this.subtitlesAvailability = 'available';
    if (this.episode && this.status === 'missing_subtitles') {
      this.status = 'ready';
    }

    // Avoid duplicating the most recent identical live cue
    const latest = this.liveHistory[this.liveHistory.length - 1];
    if (latest && latest.netflixText === cleaned && Math.abs(latest.startTime - cue.startTime) < 300) {
      return;
    }

    const draft: PracticeFragment = {
      id: `live-${this.liveHistory.length}`,
      startTime: cue.startTime,
      endTime: cue.endTime,
      netflixText: cleaned,
      startLineIndex: null,
      endLineIndex: null,
      isFallback: false,
    };

    const aligned =
      this.transcriptLines.length > 0
        ? alignSingleFragment(draft, this.transcriptLines, this.livePointer, {
            part: this.episode?.part,
          })
        : { fragment: { ...draft, isFallback: true }, nextPointer: this.livePointer, score: 0 };

    if (!aligned.fragment.isFallback) {
      this.livePointer = aligned.nextPointer;
    }

    this.liveHistory.push(aligned.fragment);
    this.liveHistoryCursor = this.liveHistory.length - 1;
    if (this.settings.hideText) {
      this.isRevealed = false;
    }
    this.emit();
  }

  private handlePlayStateChange(paused: boolean): void {
    if (this.isPaused !== paused) {
      this.isPaused = paused;
      this.emit();
    }
  }

  private handleTimeUpdate(timeMs: number): void {
    if (!this.isFullTrackLoaded || this.fragments.length === 0) {
      return;
    }

    // Check auto-pause against current fragment BEFORE advancing index on buffer tail
    if (
      this.settings.mode === 'practice' &&
      this.settings.autoPause &&
      !this.isPaused &&
      this.currentFragmentIndex >= 0
    ) {
      const active = this.fragments[this.currentFragmentIndex];
      const nextFrag = this.fragments[this.currentFragmentIndex + 1] ?? null;
      const rawPauseAt = active.endTime + this.settings.endBufferMs;
      const pauseAt = nextFrag
        ? Math.min(rawPauseAt, Math.max(active.endTime, nextFrag.startTime - 20))
        : rawPauseAt;
      if (
        timeMs >= pauseAt &&
        timeMs <= pauseAt + 1500 &&
        this.lastAutoPausedFragmentId !== active.id
      ) {
        this.lastAutoPausedFragmentId = active.id;
        this.player.pause();
        this.isPaused = true;
        this.emit();
        return;
      }
    }

    const changed = this.syncCurrentFragmentToTime(timeMs);
    const activeFrag = this.fragments[this.currentFragmentIndex] ?? null;
    const nextFrag = this.fragments[this.currentFragmentIndex + 1] ?? null;
    const activeWindowTail =
      this.settings.mode === 'watch' ? 150 : Math.max(250, this.settings.endBufferMs);
    const activeEnd = activeFrag
      ? nextFrag
        ? Math.min(activeFrag.endTime + activeWindowTail, nextFrag.startTime)
        : activeFrag.endTime + activeWindowTail
      : 0;
    const activeNow =
      activeFrag !== null &&
      timeMs >= activeFrag.startTime &&
      timeMs <= activeEnd;
    const activeChanged = activeNow !== this.isFragmentActiveNow;
    this.isFragmentActiveNow = activeNow;

    if (changed) {
      if (this.settings.hideText) {
        this.isRevealed = false;
      }
    }
    if (changed || activeChanged) {
      this.emit();
    }
  }

  private syncCurrentFragmentToTime(timeMs: number): boolean {
    if (this.fragments.length === 0) {
      const changed = this.currentFragmentIndex !== -1;
      this.currentFragmentIndex = -1;
      return changed;
    }

    // Pick the latest fragment whose startTime <= timeMs so a prior fragment's
    // endBufferMs can never swallow a rapid next line.
    let matchedIndex = 0;
    for (let i = 0; i < this.fragments.length; i += 1) {
      if (this.fragments[i].startTime <= timeMs) {
        matchedIndex = i;
      } else {
        break;
      }
    }

    // Keep index on the next fragment while crossing the gap after auto-pausing
    if (
      matchedIndex >= 0 &&
      this.fragments[matchedIndex]?.id === this.lastAutoPausedFragmentId &&
      this.currentFragmentIndex === matchedIndex + 1
    ) {
      return false;
    }

    if (matchedIndex !== this.currentFragmentIndex) {
      this.currentFragmentIndex = matchedIndex;
      return true;
    }
    return false;
  }

  private getCurrentFragment(): PracticeFragment | null {
    if (this.isFullTrackLoaded) {
      return this.fragments[this.currentFragmentIndex] ?? null;
    }
    return this.liveHistory[this.liveHistoryCursor] ?? null;
  }

  private resolveDisplayLines(fragment: PracticeFragment | null): TranscriptLine[] {
    if (!fragment) {
      return [];
    }

    if (
      !fragment.isFallback &&
      fragment.startLineIndex !== null &&
      fragment.endLineIndex !== null &&
      this.transcriptLines.length > 0
    ) {
      const start = Math.max(0, fragment.startLineIndex);
      const end = Math.min(this.transcriptLines.length - 1, fragment.endLineIndex);
      if (end >= start) {
        return this.transcriptLines.slice(start, end + 1);
      }
    }

    return [
      {
        index: -1,
        speaker: null,
        text: fragment.netflixText,
      },
    ];
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
