import { findByEpisodeId, findBySeasonEpisode } from '../domain/episodeCatalog';
import type { EpisodeRef, TranscriptLine } from '../domain/models';
import { parseTranscriptHtml, TRANSCRIPT_PARSER_VERSION } from '../domain/transcriptParser';
import type { StoragePort, TranscriptRepository } from './ports';

export const MAX_CACHED_EPISODES = 30;

export type EpisodeQuery =
  | { episodeId: string }
  | { season: number; episode: number };

export interface LoadedEpisodeResult {
  episode: EpisodeRef;
  lines: TranscriptLine[];
  fromCache: boolean;
}

export class LoadEpisodeUseCase {
  constructor(
    private readonly repository: TranscriptRepository,
    private readonly storage: StoragePort,
    private readonly now: () => number = () => Date.now(),
    private readonly maxCachedEpisodes: number = MAX_CACHED_EPISODES,
  ) {}

  async execute(query: EpisodeQuery): Promise<LoadedEpisodeResult> {
    const episode =
      'episodeId' in query
        ? findByEpisodeId(query.episodeId)
        : findBySeasonEpisode(query.season, query.episode);

    if (!episode) {
      const label =
        'episodeId' in query ? query.episodeId : `S${query.season}E${query.episode}`;
      throw new Error(`Friends episode not found in catalog: ${label}`);
    }

    const timestamp = this.now();
    const cached = await this.storage.getTranscript(episode.episodeId);
    if (
      cached &&
      cached.lines.length > 0 &&
      cached.parserVersion === TRANSCRIPT_PARSER_VERSION
    ) {
      await this.storage.saveTranscript({
        ...cached,
        lastAccessedAt: timestamp,
      });
      return {
        episode,
        lines: cached.lines,
        fromCache: true,
      };
    }

    const html = await this.repository.fetchEpisodeHtml(episode);
    const lines = parseTranscriptHtml(html);

    if (lines.length === 0) {
      throw new Error(`No dialogue lines parsed for ${episode.episodeId}`);
    }

    await this.storage.saveTranscript({
      episodeId: episode.episodeId,
      title: episode.title,
      lines,
      fetchedAt: timestamp,
      lastAccessedAt: timestamp,
      parserVersion: TRANSCRIPT_PARSER_VERSION,
    });

    await this.evictOverflow();

    return {
      episode,
      lines,
      fromCache: false,
    };
  }

  private async evictOverflow(): Promise<void> {
    const index = await this.storage.listTranscriptIndex();
    if (index.length <= this.maxCachedEpisodes) {
      return;
    }

    const sortedOldestFirst = [...index].sort(
      (a, b) => a.lastAccessedAt - b.lastAccessedAt,
    );
    const toRemoveCount = sortedOldestFirst.length - this.maxCachedEpisodes;
    for (let i = 0; i < toRemoveCount; i += 1) {
      await this.storage.deleteTranscript(sortedOldestFirst[i].episodeId);
    }
  }
}
