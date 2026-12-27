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

function readShowTitleFromContainer(container: unknown): string | null {
  if (!isRecord(container)) {
    return null;
  }
  if (isRecord(container.video)) {
    const title = readString(container.video.title);
    if (title) {
      return title;
    }
  }
  return readString(container.title);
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
    const episodeNum =
      readNumber(video.episode) ?? readNumber(video.episodeNumber) ?? readNumber(video.seq);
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

function getCandidateVideos(entry: UnknownRecord): UnknownRecord[] {
  const candidates: UnknownRecord[] = [];
  const push = (value: unknown): void => {
    if (isRecord(value)) {
      candidates.push(value);
    }
  };

  if (isRecord(entry._metadataObject)) {
    push(entry._metadataObject.video);
    push(entry._metadataObject);
  }
  if (isRecord(entry._metadata)) {
    push(entry._metadata.video);
    push(entry._metadata);
  }
  if (isRecord(entry.metadata)) {
    push(entry.metadata.video);
    push(entry.metadata);
  }
  push(entry.video);
  push(entry._video);

  if (typeof entry.getVideo === 'function') {
    try {
      push((entry.getVideo as () => unknown)());
    } catch {
      // Ignore accessor failures on Netflix player wrappers
    }
  }

  candidates.push(entry);
  return candidates;
}

function extractFromNestedCadmiumEpisode(
  entry: UnknownRecord,
  targetVideoId: string,
): Partial<NetflixBridgeMetadata> | null {
  const wrapper = isRecord(entry._video) ? entry._video : null;
  if (!wrapper) {
    return null;
  }

  const nestedMeta = isRecord(wrapper._metadata) ? wrapper._metadata : null;
  if (nestedMeta) {
    const metaCandidates: unknown[] = [
      isRecord(nestedMeta._metadataObject) ? nestedMeta._metadataObject.video : null,
      nestedMeta._metadataObject,
      nestedMeta.video,
      nestedMeta,
    ];
    for (const candidate of metaCandidates) {
      if (!isRecord(candidate)) {
        continue;
      }
      const match = extractFromSingleVideo(candidate, targetVideoId);
      if (match) {
        return match;
      }
    }
  }

  const ep = isRecord(wrapper._video) ? wrapper._video : null;
  if (!ep || ep.id === undefined || ep.id === null || String(ep.id) !== targetVideoId) {
    return null;
  }

  const seasonWrapper = isRecord(wrapper._season) ? wrapper._season : null;
  const seasonObj =
    seasonWrapper && isRecord(seasonWrapper._season) ? seasonWrapper._season : seasonWrapper;

  const showTitle =
    readShowTitleFromContainer(entry._metadataObject) ??
    readShowTitleFromContainer(nestedMeta?._metadataObject) ??
    readShowTitleFromContainer(nestedMeta) ??
    readString(entry.title);

  const season = seasonObj
    ? (readNumber(seasonObj.seq) ??
      readNumber(seasonObj.seasonNumber) ??
      readNumber(seasonObj.number))
    : null;

  const episode =
    readNumber(ep.seq) ?? readNumber(ep.episodeNumber) ?? readNumber(ep.number);
  const episodeTitle = readString(ep.title);

  if (showTitle === null && season === null && episode === null && episodeTitle === null) {
    return null;
  }

  return {
    videoId: targetVideoId,
    showTitle,
    season,
    episode,
    episodeTitle,
  };
}

function extractFromEntry(
  entry: unknown,
  targetVideoId: string,
): Partial<NetflixBridgeMetadata> | null {
  if (!isRecord(entry)) {
    return null;
  }

  // 1-3. Check _metadataObject, _metadata, metadata, video first
  for (const candidate of getCandidateVideos(entry)) {
    if (candidate === entry._video || candidate === entry) {
      continue;
    }
    const match = extractFromSingleVideo(candidate, targetVideoId);
    if (match) {
      return match;
    }
  }

  // 4. Handle nested Cadmium episode wrapper: entry._video = { _metadata, _season, _video }
  const nestedMatch = extractFromNestedCadmiumEpisode(entry, targetVideoId);
  if (nestedMatch) {
    return nestedMatch;
  }

  // 5. Fallback: entry._video directly as a plain video object, then entry itself
  if (isRecord(entry._video)) {
    const match = extractFromSingleVideo(entry._video, targetVideoId);
    if (match) {
      return match;
    }
  }

  return extractFromSingleVideo(entry, targetVideoId);
}

export function indexAllEpisodesFromMetadata(
  payload: unknown,
): Array<Partial<NetflixBridgeMetadata> & { videoId: string }> {
  if (!isRecord(payload)) {
    return [];
  }

  const video = getCandidateVideos(payload).find((candidate) => Array.isArray(candidate.seasons));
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
  const direct = extractFromEntry(payload, targetVideoId);
  if (direct) {
    return direct;
  }

  // Prefer keyed lookup if videoMetadata map contains targetVideoId directly
  if (targetVideoId in payload) {
    const keyed = extractFromEntry(payload[targetVideoId], targetVideoId);
    if (keyed) {
      return keyed;
    }
  }

  // Scan all entries in videoMetadata dictionary map
  for (const value of Object.values(payload)) {
    const match = extractFromEntry(value, targetVideoId);
    if (match) {
      return match;
    }
  }

  return null;
}
