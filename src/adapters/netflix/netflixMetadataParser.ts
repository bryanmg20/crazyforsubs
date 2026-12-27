import type { NetflixBridgeMetadata } from './bridgeProtocol';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (isRecord(value) && typeof value.value === 'string' && value.value.trim()) {
    return value.value.trim();
  }
  return null;
}

function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (isRecord(value) && typeof value.value === 'number' && Number.isFinite(value.value)) {
    return value.value;
  }
  return null;
}

function unwrapVideoObject(candidate: unknown): UnknownRecord | null {
  if (!isRecord(candidate)) {
    return null;
  }
  if (isRecord(candidate._video)) {
    return candidate._video;
  }
  if (isRecord(candidate._metadataObject) && isRecord(candidate._metadataObject.video)) {
    return candidate._metadataObject.video;
  }
  if (isRecord(candidate._metadata) && isRecord(candidate._metadata.video)) {
    return candidate._metadata.video;
  }
  if (isRecord(candidate.metadata) && isRecord(candidate.metadata.video)) {
    return candidate.metadata.video;
  }
  if (typeof candidate.getVideo === 'function') {
    try {
      const result = (candidate.getVideo as () => unknown)();
      if (isRecord(result)) {
        return result;
      }
    } catch {
      // Ignore accessor failures on Netflix player wrappers
    }
  }
  if (isRecord(candidate.video)) {
    return candidate.video;
  }
  return candidate;
}

function extractFromSingleVideo(
  video: UnknownRecord,
  targetVideoId: string,
): Partial<NetflixBridgeMetadata> | null {
  const showTitle = readString(video.title);
  const seasons = video.seasons;

  if (Array.isArray(seasons)) {
    for (const seasonNode of seasons) {
      if (!isRecord(seasonNode)) {
        continue;
      }
      const seasonNum =
        readNumber(seasonNode.seq) ??
        readNumber(seasonNode.seasonNumber) ??
        readNumber(seasonNode.number);
      const episodes = seasonNode.episodes;
      if (!Array.isArray(episodes)) {
        continue;
      }

      for (const epNode of episodes) {
        if (!isRecord(epNode)) {
          continue;
        }
        const epId = epNode.id ?? epNode.episodeId;
        if (epId === undefined || epId === null || String(epId) !== targetVideoId) {
          continue;
        }
        const episodeNum =
          readNumber(epNode.seq) ??
          readNumber(epNode.episodeNumber) ??
          readNumber(epNode.number);
        const episodeTitle = readString(epNode.title);

        return {
          videoId: targetVideoId,
          showTitle,
          season: seasonNum,
          episode: episodeNum,
          episodeTitle,
        };
      }
    }
  }

  // Handle currentEpisode or flat video objects matching targetVideoId
  const currentEpisode = isRecord(video.currentEpisode) ? video.currentEpisode : null;
  if (currentEpisode && currentEpisode.id !== undefined && String(currentEpisode.id) === targetVideoId) {
    return {
      videoId: targetVideoId,
      showTitle,
      season:
        readNumber(currentEpisode.seasonNumber) ??
        readNumber(currentEpisode.season) ??
        readNumber(video.seasonNumber),
      episode:
        readNumber(currentEpisode.seq) ??
        readNumber(currentEpisode.episodeNumber) ??
        readNumber(currentEpisode.episode),
      episodeTitle: readString(currentEpisode.title),
    };
  }

  if (video.id !== undefined && String(video.id) === targetVideoId) {
    const seasonNum = readNumber(video.season) ?? readNumber(video.seasonNumber);
    const episodeNum = readNumber(video.episode) ?? readNumber(video.episodeNumber) ?? readNumber(video.seq);
    if (seasonNum !== null || episodeNum !== null || showTitle !== null) {
      return {
        videoId: targetVideoId,
        showTitle,
        season: seasonNum,
        episode: episodeNum,
        episodeTitle: readString(video.episodeTitle) ?? (episodeNum !== null ? showTitle : null),
      };
    }
  }

  return null;
}

export function indexAllEpisodesFromMetadata(
  payload: unknown,
): Array<Partial<NetflixBridgeMetadata> & { videoId: string }> {
  const video = unwrapVideoObject(payload);
  if (!video || !Array.isArray(video.seasons)) {
    return [];
  }

  const showTitle = readString(video.title);
  const entries: Array<Partial<NetflixBridgeMetadata> & { videoId: string }> = [];

  for (const seasonNode of video.seasons) {
    if (!isRecord(seasonNode) || !Array.isArray(seasonNode.episodes)) {
      continue;
    }
    const seasonNum =
      readNumber(seasonNode.seq) ??
      readNumber(seasonNode.seasonNumber) ??
      readNumber(seasonNode.number);

    for (const epNode of seasonNode.episodes) {
      if (!isRecord(epNode)) {
        continue;
      }
      const epId = epNode.id ?? epNode.episodeId;
      if (epId === undefined || epId === null) {
        continue;
      }
      entries.push({
        videoId: String(epId),
        showTitle,
        season: seasonNum,
        episode:
          readNumber(epNode.seq) ??
          readNumber(epNode.episodeNumber) ??
          readNumber(epNode.number),
        episodeTitle: readString(epNode.title),
      });
    }
  }

  return entries;
}

export function extractEpisodeFromVideoMetadata(
  payload: unknown,
  targetVideoId: string,
): Partial<NetflixBridgeMetadata> | null {
  if (!targetVideoId || !isRecord(payload)) {
    return null;
  }

  // Try direct/wrapped single video payload first (e.g. /metadata JSON response)
  const direct = unwrapVideoObject(payload);
  if (direct && (Array.isArray(direct.seasons) || direct.id !== undefined || isRecord(direct.currentEpisode))) {
    const match = extractFromSingleVideo(direct, targetVideoId);
    if (match) {
      return match;
    }
  }

  // Try videoMetadata dictionary map: { [movieId]: { _video / _metadataObject.video } }
  for (const value of Object.values(payload)) {
    const unwrapped = unwrapVideoObject(value);
    if (!unwrapped) {
      continue;
    }
    const match = extractFromSingleVideo(unwrapped, targetVideoId);
    if (match) {
      return match;
    }
  }

  return null;
}
