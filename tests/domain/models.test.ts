import { describe, expect, it } from 'vitest';
import {
  clampEndBufferMs,
  DEFAULT_SETTINGS,
  formatEpisodeId,
  MAX_END_BUFFER_MS,
  MIN_END_BUFFER_MS,
  normalizeSettings,
  PLAYBACK_RATES,
  type PracticeFragment,
  type PracticeSnapshot,
} from '../../src/domain/models';

describe('domain models and default settings', () => {
  it('defines expected DEFAULT_SETTINGS matching SPEC.md', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      mode: 'practice',
      practiceEnabled: true,
      hideText: true,
      autoPause: true,
      showSpeaker: false,
      showOverlay: true,
      playbackRate: 1,
      endBufferMs: 200,
    });
    expect(Object.isFrozen(DEFAULT_SETTINGS)).toBe(true);
    expect(PLAYBACK_RATES).toEqual([0.75, 0.85, 0.9, 1]);
  });

  it('formats season and episode IDs consistently', () => {
    expect(formatEpisodeId(1, 1)).toBe('S01E01');
    expect(formatEpisodeId(10, 18)).toBe('S10E18');
    expect(formatEpisodeId(3, 25)).toBe('S03E25');
  });

  it('clamps endBufferMs within [0, 600]', () => {
    expect(clampEndBufferMs(-50)).toBe(MIN_END_BUFFER_MS);
    expect(clampEndBufferMs(200.4)).toBe(200);
    expect(clampEndBufferMs(9999)).toBe(MAX_END_BUFFER_MS);
    expect(clampEndBufferMs(Number.NaN)).toBe(DEFAULT_SETTINGS.endBufferMs);
  });

  it('normalizes partial, legacy, or invalid settings cleanly', () => {
    expect(normalizeSettings()).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(
      normalizeSettings({
        practiceEnabled: false,
        showSpeaker: true,
        playbackRate: 0.85,
        endBufferMs: 750,
      }),
    ).toEqual({
      mode: 'off',
      practiceEnabled: false,
      hideText: true,
      autoPause: true,
      showSpeaker: true,
      showOverlay: true,
      playbackRate: 0.85,
      endBufferMs: 600,
    });

    expect(
      normalizeSettings({
        mode: 'watch',
        showOverlay: false,
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      mode: 'watch',
      practiceEnabled: false,
      showOverlay: false,
    });

    expect(normalizeSettings({ playbackRate: -1 }).playbackRate).toBe(1);
    expect(normalizeSettings({ playbackRate: Number.POSITIVE_INFINITY }).playbackRate).toBe(1);
  });

  it('supports PracticeFragment and PracticeSnapshot structures', () => {
    const fragment: PracticeFragment = {
      id: 'frag-0',
      startTime: 1000,
      endTime: 3500,
      netflixText: 'How you doin?',
      startLineIndex: 4,
      endLineIndex: 4,
      isFallback: false,
    };

    const snapshot: PracticeSnapshot = {
      status: 'ready',
      errorMessage: null,
      episode: {
        episodeId: 'S01E01',
        season: 1,
        episode: 1,
        title: 'The One Where Monica Gets a Roommate',
        url: 'season1/101pilot.htm',
      },
      settings: { ...DEFAULT_SETTINGS },
      totalLines: 300,
      totalFragments: 120,
      currentFragmentIndex: 0,
      currentFragment: fragment,
      displayLines: [{ index: 4, speaker: 'Joey', text: 'How you doin?' }],
      activeDisplayLines: [{ index: 4, speaker: 'Joey', text: 'How you doin?' }],
      isRevealed: false,
      isPaused: false,
      isFullTrackLoaded: true,
      isFragmentActiveNow: true,
    };

    expect(snapshot.status).toBe('ready');
    expect(snapshot.currentFragment?.isFallback).toBe(false);
    expect(snapshot.displayLines[0]?.speaker).toBe('Joey');
    expect(snapshot.activeDisplayLines[0]?.speaker).toBe('Joey');
    expect(snapshot.isFragmentActiveNow).toBe(true);
  });
});
