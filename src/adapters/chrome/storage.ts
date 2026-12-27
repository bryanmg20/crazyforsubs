import type { StoragePort } from '../../application/ports';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type CachedTranscript,
  type Settings,
} from '../../domain/models';

export const SETTINGS_STORAGE_KEY = 'settings';
export const TRANSCRIPT_CACHE_PREFIX = 'transcriptCache:';
export const TRANSCRIPT_INDEX_KEY = 'transcriptCacheIndex';

export interface TranscriptIndexEntry {
  episodeId: string;
  lastAccessedAt: number;
}

export interface StorageAreaLike {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function cacheKey(episodeId: string): string {
  return `${TRANSCRIPT_CACHE_PREFIX}${episodeId.toUpperCase()}`;
}

export class ChromeStorageAdapter implements StoragePort {
  constructor(private readonly area: StorageAreaLike = chrome.storage.local) {}

  async getSettings(): Promise<Settings> {
    const data = await this.area.get(SETTINGS_STORAGE_KEY);
    const raw = data[SETTINGS_STORAGE_KEY] as Partial<Settings> | undefined;
    return raw ? normalizeSettings(raw) : { ...DEFAULT_SETTINGS };
  }

  async saveSettings(settings: Settings): Promise<void> {
    const normalized = normalizeSettings(settings);
    await this.area.set({ [SETTINGS_STORAGE_KEY]: normalized });
  }

  async getTranscript(episodeId: string): Promise<CachedTranscript | null> {
    const key = cacheKey(episodeId);
    const data = await this.area.get(key);
    const entry = data[key] as CachedTranscript | undefined;
    if (!entry || !Array.isArray(entry.lines)) {
      return null;
    }
    return entry;
  }

  async saveTranscript(entry: CachedTranscript): Promise<void> {
    const normalizedId = entry.episodeId.toUpperCase();
    const key = cacheKey(normalizedId);
    const index = await this.readIndex();
    const filtered = index.filter((item) => item.episodeId !== normalizedId);
    filtered.push({
      episodeId: normalizedId,
      lastAccessedAt: entry.lastAccessedAt,
    });

    await this.area.set({
      [key]: { ...entry, episodeId: normalizedId },
      [TRANSCRIPT_INDEX_KEY]: filtered,
    });
  }

  async deleteTranscript(episodeId: string): Promise<void> {
    const normalizedId = episodeId.toUpperCase();
    const key = cacheKey(normalizedId);
    const index = await this.readIndex();
    const filtered = index.filter((item) => item.episodeId !== normalizedId);

    await this.area.remove(key);
    await this.area.set({ [TRANSCRIPT_INDEX_KEY]: filtered });
  }

  async listTranscriptIndex(): Promise<TranscriptIndexEntry[]> {
    return this.readIndex();
  }

  private async readIndex(): Promise<TranscriptIndexEntry[]> {
    const data = await this.area.get(TRANSCRIPT_INDEX_KEY);
    const raw = data[TRANSCRIPT_INDEX_KEY];
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter(
      (item): item is TranscriptIndexEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as TranscriptIndexEntry).episodeId === 'string' &&
        typeof (item as TranscriptIndexEntry).lastAccessedAt === 'number',
    );
  }
}
