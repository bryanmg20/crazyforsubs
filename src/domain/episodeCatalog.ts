import rawEpisodes from './episodes.json';
import { formatEpisodeId, type EpisodeRef } from './models';

const EPISODES: readonly EpisodeRef[] = rawEpisodes as EpisodeRef[];

const BY_ID = new Map<string, EpisodeRef>();
const BY_SEASON = new Map<number, EpisodeRef[]>();
const BY_NORMALIZED_TITLE = new Map<string, EpisodeRef>();

function normalizeTitle(raw: string): string {
  let text = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Strip common leading prefixes such as "Friends - S01E01 -" or "Ep. 1:"
  text = text.replace(/^friends\s*[-:·]?\s*/i, '');
  text = text.replace(/^(?:s\d{1,2}\s*[:.]?\s*e\d{1,2}|t\d{1,2}\s*[:.]?\s*e\d{1,2})\s*[-:·]?\s*/i, '');
  text = text.replace(/^(?:episode|ep\.?)\s*\d+\s*[-:·]?\s*/i, '');

  // Normalize part suffixes to (1) / (2)
  text = text.replace(/\bparts?\s*(?:i{1,2}|one|two|1|2)\b/gi, (match) => {
    if (/\b(?:ii|two|2)\b/i.test(match)) return '2';
    return '1';
  });

  // Replace smart quotes and punctuation with spaces
  text = text
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/'s\b/g, 's')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  return text;
}

for (const episode of EPISODES) {
  BY_ID.set(episode.episodeId, episode);

  const seasonList = BY_SEASON.get(episode.season) ?? [];
  seasonList.push(episode);
  BY_SEASON.set(episode.season, seasonList);

  const normalized = normalizeTitle(episode.title);
  if (normalized) {
    BY_NORMALIZED_TITLE.set(normalized, episode);
  }
}

// Common Netflix title aliases for the pilot episode
const pilot = BY_ID.get('S01E01');
if (pilot) {
  BY_NORMALIZED_TITLE.set('the pilot', pilot);
  BY_NORMALIZED_TITLE.set('pilot', pilot);
  BY_NORMALIZED_TITLE.set('the one where monica gets a new roommate', pilot);
}

export function getAllEpisodes(): readonly EpisodeRef[] {
  return EPISODES;
}

export function listSeasons(): number[] {
  return [...BY_SEASON.keys()].sort((a, b) => a - b);
}

export function listEpisodesBySeason(season: number): EpisodeRef[] {
  const list = BY_SEASON.get(Math.trunc(season));
  return list ? [...list] : [];
}

export function findBySeasonEpisode(season: number, episode: number): EpisodeRef | undefined {
  if (!Number.isFinite(season) || !Number.isFinite(episode)) {
    return undefined;
  }
  return BY_ID.get(formatEpisodeId(season, episode));
}

export function findByEpisodeId(episodeId: string): EpisodeRef | undefined {
  if (!episodeId) return undefined;
  return BY_ID.get(episodeId.trim().toUpperCase());
}

export function findByTitle(rawTitle: string): EpisodeRef | undefined {
  if (!rawTitle || typeof rawTitle !== 'string') {
    return undefined;
  }
  const normalized = normalizeTitle(rawTitle);
  if (!normalized) {
    return undefined;
  }

  const exact = BY_NORMALIZED_TITLE.get(normalized);
  if (exact) {
    return exact;
  }

  // Try matching titles that contain the normalized query or vice versa for longer strings
  if (normalized.length >= 12) {
    for (const [key, ep] of BY_NORMALIZED_TITLE.entries()) {
      if (key === normalized || key.includes(normalized) || normalized.includes(key)) {
        if (key.length >= 10) {
          return ep;
        }
      }
    }
  }

  return undefined;
}
