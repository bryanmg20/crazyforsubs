import { describe, expect, it } from 'vitest';
import { detectEpisodeFromSignals } from '../../src/adapters/netflix/episodeDetector';

const WATCH_URL = 'https://www.netflix.com/watch/70273997';

describe('detectEpisodeFromSignals', () => {
  it('prefers structured MAIN-world bridge metadata for Friends', () => {
    const result = detectEpisodeFromSignals({
      url: WATCH_URL,
      metadata: {
        videoId: '70273997',
        showTitle: 'Friends',
        season: 2,
        episode: 7,
        episodeTitle: 'The One Where Ross Finds Out',
      },
      domTitleTexts: ['Friends S1:E1'],
    });

    expect(result.kind).toBe('friends');
    if (result.kind === 'friends') {
      expect(result.episode.episodeId).toBe('S02E07');
      expect(result.videoId).toBe('70273997');
    }
  });

  it('detects English S1:E1 and localized T1:E1 / Temporada DOM patterns', () => {
    const enResult = detectEpisodeFromSignals({
      url: WATCH_URL,
      domTitleTexts: ['Friends S1:E1 The Pilot'],
    });
    expect(enResult.kind).toBe('friends');
    if (enResult.kind === 'friends') {
      expect(enResult.episode.episodeId).toBe('S01E01');
    }

    const esShort = detectEpisodeFromSignals({
      url: WATCH_URL,
      domTitleTexts: ['Friends T3:E2'],
    });
    expect(esShort.kind).toBe('friends');
    if (esShort.kind === 'friends') {
      expect(esShort.episode.episodeId).toBe('S03E02');
    }

    const esLong = detectEpisodeFromSignals({
      url: WATCH_URL,
      domTitleTexts: ['Friends Temporada 10, Episodio 18'],
    });
    expect(esLong.kind).toBe('friends');
    if (esLong.kind === 'friends') {
      expect(esLong.episode.episodeId).toBe('S10E18');
    }
  });

  it('matches title-only strings when show prefix is missing', () => {
    const result = detectEpisodeFromSignals({
      url: WATCH_URL,
      domTitleTexts: ["The One With Ross's Wedding: Part II"],
    });
    expect(result.kind).toBe('friends');
    if (result.kind === 'friends') {
      expect(result.episode.episodeId).toBe('S04E24');
    }
  });

  it('rejects non-Friends shows and non-watch URLs', () => {
    expect(
      detectEpisodeFromSignals({
        url: WATCH_URL,
        metadata: { showTitle: 'The Office', season: 1, episode: 1 },
        domTitleTexts: ['The Office S1:E1 Pilot'],
      }),
    ).toEqual({ kind: 'not_friends' });

    expect(
      detectEpisodeFromSignals({
        url: WATCH_URL,
        domTitleTexts: ['Seinfeld S1:E1 The Seinfeld Chronicles'],
      }),
    ).toEqual({ kind: 'not_friends' });

    expect(
      detectEpisodeFromSignals({
        url: 'https://www.netflix.com/browse',
        domTitleTexts: ['Friends'],
      }),
    ).toEqual({ kind: 'not_friends' });
  });
});
