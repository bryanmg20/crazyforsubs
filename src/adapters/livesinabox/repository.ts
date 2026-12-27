import type { TranscriptRepository } from '../../application/ports';
import type { EpisodeRef } from '../../domain/models';

export const LIVESINABOX_BASE_URL = 'https://www.livesinabox.com/friends/';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class LivesInABoxRepository implements TranscriptRepository {
  constructor(
    private readonly fetchFn: FetchLike = (input, init) => fetch(input, init),
    private readonly baseUrl: string = LIVESINABOX_BASE_URL,
  ) {}

  buildEpisodeUrl(episode: EpisodeRef): string {
    const cleanBase = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    const cleanPath = episode.url.replace(/^\/+/, '');
    return `${cleanBase}${cleanPath}`;
  }

  async fetchEpisodeHtml(episode: EpisodeRef): Promise<string> {
    const url = this.buildEpisodeUrl(episode);
    const response = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
      },
    });

    if (!response.ok) {
      throw new Error(
        `Failed to fetch transcript for ${episode.episodeId} (${response.status} ${response.statusText})`,
      );
    }

    const html = await response.text();
    if (!html.trim()) {
      throw new Error(`Received empty transcript HTML for ${episode.episodeId}`);
    }

    return html;
  }
}
