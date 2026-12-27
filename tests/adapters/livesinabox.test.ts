import { describe, expect, it, vi } from 'vitest';
import { LivesInABoxRepository } from '../../src/adapters/livesinabox/repository';
import type { EpisodeRef } from '../../src/domain/models';

const EPISODE: EpisodeRef = {
  episodeId: 'S01E01',
  season: 1,
  episode: 1,
  title: 'The One Where Monica Gets a Roommate',
  url: 'season1/101pilot.htm',
};

describe('LivesInABoxRepository', () => {
  it('fetches episode HTML from the expected livesinabox.com URL', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response('<html><body><p><b>Monica:</b> Hi!</p></body></html>', {
          status: 200,
          statusText: 'OK',
        }),
    );

    const repo = new LivesInABoxRepository(fetchFn);
    const html = await repo.fetchEpisodeHtml(EPISODE);

    expect(fetchFn).toHaveBeenCalledWith(
      'https://www.livesinabox.com/friends/season1/101pilot.htm',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(html).toContain('Monica:');
  });

  it('throws clean HTTP error on non-OK response', async () => {
    const fetchFn = vi.fn(
      async () => new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    );

    const repo = new LivesInABoxRepository(fetchFn);
    await expect(repo.fetchEpisodeHtml(EPISODE)).rejects.toThrow(/404 Not Found/);
  });

  it('throws clean error on empty body', async () => {
    const fetchFn = vi.fn(async () => new Response('   ', { status: 200, statusText: 'OK' }));
    const repo = new LivesInABoxRepository(fetchFn);
    await expect(repo.fetchEpisodeHtml(EPISODE)).rejects.toThrow(/empty transcript HTML/i);
  });
});
