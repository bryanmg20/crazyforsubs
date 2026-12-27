import { describe, expect, it } from 'vitest';
import {
  ChromeStorageAdapter,
  SETTINGS_STORAGE_KEY,
  TRANSCRIPT_CACHE_PREFIX,
  TRANSCRIPT_INDEX_KEY,
  type StorageAreaLike,
} from '../../src/adapters/chrome/storage';
import { DEFAULT_SETTINGS, type CachedTranscript } from '../../src/domain/models';

class MockStorageArea implements StorageAreaLike {
  data = new Map<string, unknown>();

  async get(keys?: string | string[] | Record<string, unknown> | null) {
    const out: Record<string, unknown> = {};
    if (keys === null || keys === undefined) {
      for (const [k, v] of this.data.entries()) out[k] = v;
      return out;
    }
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    for (const k of list) {
      if (this.data.has(k)) out[k] = this.data.get(k);
    }
    return out;
  }

  async set(items: Record<string, unknown>) {
    for (const [k, v] of Object.entries(items)) {
      this.data.set(k, v);
    }
  }

  async remove(keys: string | string[]) {
    const list = typeof keys === 'string' ? [keys] : keys;
    for (const k of list) {
      this.data.delete(k);
    }
  }
}

describe('ChromeStorageAdapter', () => {
  it('returns DEFAULT_SETTINGS when empty and persists normalized settings', async () => {
    const area = new MockStorageArea();
    const adapter = new ChromeStorageAdapter(area);

    expect(await adapter.getSettings()).toEqual(DEFAULT_SETTINGS);

    await adapter.saveSettings({
      ...DEFAULT_SETTINGS,
      playbackRate: 0.85,
      endBufferMs: 999,
      showSpeaker: true,
    });

    expect(area.data.has(SETTINGS_STORAGE_KEY)).toBe(true);
    expect(await adapter.getSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      playbackRate: 0.85,
      endBufferMs: 600,
      showSpeaker: true,
    });
  });

  it('saves, retrieves, updates index, and deletes cached transcripts', async () => {
    const area = new MockStorageArea();
    const adapter = new ChromeStorageAdapter(area);

    const entry: CachedTranscript = {
      episodeId: 's01e01',
      title: 'The One Where Monica Gets a Roommate',
      lines: [{ index: 0, speaker: 'Monica', text: "There's nothing to tell!" }],
      fetchedAt: 100,
      lastAccessedAt: 100,
    };

    await adapter.saveTranscript(entry);
    expect(area.data.has(`${TRANSCRIPT_CACHE_PREFIX}S01E01`)).toBe(true);
    expect(area.data.get(TRANSCRIPT_INDEX_KEY)).toEqual([
      { episodeId: 'S01E01', lastAccessedAt: 100 },
    ]);

    const loaded = await adapter.getTranscript('S01E01');
    expect(loaded?.lines).toEqual(entry.lines);

    // Update lastAccessedAt without duplicating index entry
    await adapter.saveTranscript({ ...entry, lastAccessedAt: 500 });
    expect(await adapter.listTranscriptIndex()).toEqual([
      { episodeId: 'S01E01', lastAccessedAt: 500 },
    ]);

    await adapter.deleteTranscript('S01E01');
    expect(await adapter.getTranscript('S01E01')).toBeNull();
    expect(await adapter.listTranscriptIndex()).toEqual([]);
  });
});
