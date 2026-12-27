import { describe, expect, it } from 'vitest';
import {
  findByEpisodeId,
  findBySeasonEpisode,
  findByTitle,
  getAllEpisodes,
  listEpisodesBySeason,
  listSeasons,
} from '../../src/domain/episodeCatalog';

describe('episodeCatalog', () => {
  it('contains exactly 236 episodes across Seasons 1-10 with unique keys', () => {
    const all = getAllEpisodes();
    expect(all).toHaveLength(236);
    expect(listSeasons()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const ids = new Set<string>();
    const pairs = new Set<string>();

    for (const ep of all) {
      expect(ep.episodeId).toMatch(/^S\d{2}E\d{2}$/);
      expect(ep.title.trim().length).toBeGreaterThan(0);
      expect(ep.url).toMatch(/^(?:season[1-9]\/[a-z0-9_-]+\.html?|10\d{2}\.shtml)$/i);

      expect(ids.has(ep.episodeId)).toBe(false);
      ids.add(ep.episodeId);

      const pairKey = `${ep.season}:${ep.episode}`;
      expect(pairs.has(pairKey)).toBe(false);
      pairs.add(pairKey);
    }

    expect(listEpisodesBySeason(1)).toHaveLength(24);
    expect(listEpisodesBySeason(3)).toHaveLength(25);
    expect(listEpisodesBySeason(6)).toHaveLength(25);
    expect(listEpisodesBySeason(10)).toHaveLength(18);
  });

  it('annotates all 9 combined two-part episodes with part: 1 | 2 sharing one URL', () => {
    const pairs: Array<[number, number, number]> = [
      [2, 12, 13],
      [4, 23, 24],
      [5, 23, 24],
      [6, 15, 16],
      [6, 24, 25],
      [7, 23, 24],
      [8, 23, 24],
      [9, 23, 24],
      [10, 17, 18],
    ];

    for (const [season, ep1, ep2] of pairs) {
      const first = findBySeasonEpisode(season, ep1);
      const second = findBySeasonEpisode(season, ep2);
      expect(first?.part).toBe(1);
      expect(second?.part).toBe(2);
      expect(first?.url).toBe(second?.url);
    }

    // Season 10 files live at root of /friends/, not /friends/season10/
    expect(findBySeasonEpisode(10, 1)?.url).toBe('1001.shtml');
    expect(findBySeasonEpisode(10, 17)?.url).toBe('1017.shtml');
    expect(findBySeasonEpisode(10, 18)?.url).toBe('1017.shtml');
  });

  it('looks up episodes by season/episode and episodeId', () => {
    expect(findBySeasonEpisode(1, 1)?.title).toBe('The One Where Monica Gets a Roommate');
    expect(findByEpisodeId('s01e01')?.url).toBe('season1/101pilot.htm');
    expect(findBySeasonEpisode(10, 19)).toBeUndefined();
    expect(findBySeasonEpisode(11, 1)).toBeUndefined();
  });

  it('looks up episodes by normalized titles, aliases, and part markers', () => {
    expect(findByTitle('The Pilot')?.episodeId).toBe('S01E01');
    expect(findByTitle('S1:E1 The One Where Monica Gets a New Roommate')?.episodeId).toBe('S01E01');
    expect(findByTitle("The One With Ross's Wedding: Part II")?.episodeId).toBe('S04E24');
    expect(findByTitle('The Last One: Part 1')?.episodeId).toBe('S10E17');
    expect(findByTitle('The Last One (2)')?.episodeId).toBe('S10E18');
    expect(findByTitle('The One with the East German Laundry Detergent')?.episodeId).toBe('S01E05');
    expect(findByTitle('Breaking Bad Pilot')).toBeUndefined();
  });
});
