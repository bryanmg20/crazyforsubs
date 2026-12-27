import { describe, expect, it, vi } from 'vitest';
import {
  LoadEpisodeUseCase,
  MAX_CACHED_EPISODES,
} from '../../src/application/loadEpisode';
import type { StoragePort, TranscriptRepository } from '../../src/application/ports';
import {
  DEFAULT_SETTINGS,
  formatEpisodeId,
  type CachedTranscript,
  type Settings,
} from '../../src/domain/models';

class InMemoryStorage implements StoragePort {
  settings: Settings = { ...DEFAULT_SETTINGS };
  transcripts = new Map<string, CachedTranscript>();

  async getSettings(): Promise<Settings> {
    return { ...this.settings };
  }

  async saveSettings(settings: Settings): Promise<void> {
    this.settings = { ...settings };
  }

  async getTranscript(episodeId: string): Promise<CachedTranscript | null> {
    return this.transcripts.get(episodeId) ?? null;
  }

  async saveTranscript(entry: CachedTranscript): Promise<void> {
    this.transcripts.set(entry.episodeId, entry);
  }

  async deleteTranscript(episodeId: string): Promise<void> {
    this.transcripts.delete(episodeId);
  }

  async listTranscriptIndex(): Promise<Array<{ episodeId: string; lastAccessedAt: number }>> {
    return [...this.transcripts.values()].map((t) => ({
      episodeId: t.episodeId,
      lastAccessedAt: t.lastAccessedAt,
    }));
  }
}

const SAMPLE_HTML = `
  <p>[Scene: Central Perk]</p>
  <p><b>Monica:</b> There's nothing to tell! He's just some guy I work with!</p>
  <p><b>Joey:</b> Come on, you're going out with the guy!</p>
`;

describe('LoadEpisodeUseCase', () => {
  it('fetches, parses, and caches on cache miss, then serves from cache on hit', async () => {
    let clock = 1000;
    const storage = new InMemoryStorage();
    const fetchEpisodeHtml = vi.fn(async () => SAMPLE_HTML);
    const repo: TranscriptRepository = { fetchEpisodeHtml };
    const useCase = new LoadEpisodeUseCase(repo, storage, () => clock);

    const first = await useCase.execute({ season: 1, episode: 1 });
    expect(first.fromCache).toBe(false);
    expect(first.episode.episodeId).toBe('S01E01');
    expect(first.lines).toHaveLength(3);
    expect(fetchEpisodeHtml).toHaveBeenCalledTimes(1);
    expect((await storage.getTranscript('S01E01'))?.lastAccessedAt).toBe(1000);

    clock = 5000;
    const second = await useCase.execute({ episodeId: 'S01E01' });
    expect(second.fromCache).toBe(true);
    expect(second.lines).toEqual(first.lines);
    expect(fetchEpisodeHtml).toHaveBeenCalledTimes(1);
    expect((await storage.getTranscript('S01E01'))?.lastAccessedAt).toBe(5000);
  });

  it('throws cleanly when episode is not in the catalog', async () => {
    const storage = new InMemoryStorage();
    const repo: TranscriptRepository = {
      fetchEpisodeHtml: vi.fn(async () => SAMPLE_HTML),
    };
    const useCase = new LoadEpisodeUseCase(repo, storage);

    await expect(useCase.execute({ season: 11, episode: 1 })).rejects.toThrow(/not found/i);
    await expect(useCase.execute({ episodeId: 'S99E99' })).rejects.toThrow(/not found/i);
  });

  it('evicts the least recently accessed episode when caching the 31st episode', async () => {
    let clock = 1;
    const storage = new InMemoryStorage();
    const repo: TranscriptRepository = {
      fetchEpisodeHtml: vi.fn(async () => SAMPLE_HTML),
    };
    const useCase = new LoadEpisodeUseCase(repo, storage, () => (clock += 1));

    // Cache episodes S01E01..S01E24 and S02E01..S02E06 (30 episodes)
    for (let ep = 1; ep <= 24; ep += 1) {
      await useCase.execute({ season: 1, episode: ep });
    }
    for (let ep = 1; ep <= 6; ep += 1) {
      await useCase.execute({ season: 2, episode: ep });
    }

    expect(storage.transcripts.size).toBe(MAX_CACHED_EPISODES);

    // Touch S01E01 so S01E02 becomes the least recently accessed
    await useCase.execute({ episodeId: formatEpisodeId(1, 1) });

    // Load 31st episode -> should evict S01E02, keep S01E01
    await useCase.execute({ season: 2, episode: 7 });

    expect(storage.transcripts.size).toBe(MAX_CACHED_EPISODES);
    expect(storage.transcripts.has('S01E01')).toBe(true);
    expect(storage.transcripts.has('S01E02')).toBe(false);
    expect(storage.transcripts.has('S02E07')).toBe(true);
  });

  it('re-fetches and upgrades cached transcripts with missing or older parserVersion', async () => {
    const storage = new InMemoryStorage();
    await storage.saveTranscript({
      episodeId: 'S01E01',
      title: 'Old Cached Entry',
      lines: [{ index: 0, speaker: 'Monica', text: 'Truncated old line' }],
      fetchedAt: 10,
      lastAccessedAt: 10,
    });

    const fetchEpisodeHtml = vi.fn(async () => SAMPLE_HTML);
    const repo: TranscriptRepository = { fetchEpisodeHtml };
    const useCase = new LoadEpisodeUseCase(repo, storage, () => 200);

    const result = await useCase.execute({ season: 1, episode: 1 });
    expect(result.fromCache).toBe(false);
    expect(fetchEpisodeHtml).toHaveBeenCalledTimes(1);
    expect(result.lines).toHaveLength(3);
    expect((await storage.getTranscript('S01E01'))?.parserVersion).toBeTypeOf('number');
  });
});
