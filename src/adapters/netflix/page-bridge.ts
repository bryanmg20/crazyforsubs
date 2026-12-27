import type { SubtitleCue } from '../../domain/models';
import {
  BRIDGE_SOURCE,
  isContentToBridgeMessage,
  type BridgeToContentMessage,
  type NetflixBridgeMetadata,
} from './bridgeProtocol';
import { isEnglishTtml, parseTtml } from './ttmlParser';

interface BridgeWindow extends Window {
  __crazyForSubsBridgeInstalled?: boolean;
  netflix?: {
    appContext?: {
      state?: {
        playerApp?: {
          getAPI?: () => {
            videoPlayer?: {
              getAllPlayerSessionIds?: () => string[];
              getVideoPlayerBySessionId?: (id: string) => NetflixVideoPlayer | undefined;
            };
          };
          getState?: () => {
            videoPlayer?: {
              playbackStateBySessionId?: Record<string, { movieId?: string | number }>;
            };
          };
        };
      };
    };
    falcorCache?: {
      videos?: Record<string, Record<string, unknown>>;
    };
  };
}

interface NetflixVideoPlayer {
  seek?: (timeMs: number) => void;
  getMovieId?: () => string | number | undefined;
  getTimedTextTrack?: () => { bcp47?: string; isNoneTrack?: boolean; trackType?: string } | undefined;
  getTimedTextTrackList?: () => Array<{ bcp47?: string; isNoneTrack?: boolean; trackType?: string }> | undefined;
}

const win = window as BridgeWindow;

if (!win.__crazyForSubsBridgeInstalled) {
  win.__crazyForSubsBridgeInstalled = true;

  let cachedVideoId: string | null = null;
  let cachedCues: SubtitleCue[] = [];

  const postToContent = (message: BridgeToContentMessage): void => {
    try {
      window.postMessage(message, '*');
    } catch {
      // Ignore postMessage failures during page teardown
    }
  };

  const getVideoIdFromUrl = (): string | null => {
    const match = window.location.pathname.match(/\/watch\/(\d+)/);
    return match ? match[1] : null;
  };

  const getActiveVideoPlayer = (): NetflixVideoPlayer | null => {
    try {
      const api = win.netflix?.appContext?.state?.playerApp?.getAPI?.();
      const videoPlayer = api?.videoPlayer;
      if (!videoPlayer?.getAllPlayerSessionIds || !videoPlayer.getVideoPlayerBySessionId) {
        return null;
      }
      const sessionIds = videoPlayer.getAllPlayerSessionIds();
      if (!sessionIds || sessionIds.length === 0) {
        return null;
      }
      // Prefer a watch session if multiple exist
      const preferred =
        sessionIds.find((id) => id.includes('watch')) ?? sessionIds[sessionIds.length - 1];
      return videoPlayer.getVideoPlayerBySessionId(preferred) ?? null;
    } catch {
      return null;
    }
  };

  const extractStringValue = (node: unknown): string | null => {
    if (typeof node === 'string' && node.trim()) {
      return node.trim();
    }
    if (typeof node === 'object' && node !== null && 'value' in node) {
      const val = (node as { value?: unknown }).value;
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    return null;
  };

  const extractNumberValue = (node: unknown): number | null => {
    if (typeof node === 'number' && Number.isFinite(node)) {
      return node;
    }
    if (typeof node === 'object' && node !== null && 'value' in node) {
      const val = (node as { value?: unknown }).value;
      if (typeof val === 'number' && Number.isFinite(val)) {
        return val;
      }
    }
    return null;
  };

  const readTrackStatus = (): { enabled: boolean | null; language: string | null } => {
    const player = getActiveVideoPlayer();
    if (!player?.getTimedTextTrack) {
      return { enabled: null, language: null };
    }
    try {
      const track = player.getTimedTextTrack();
      if (!track) {
        return { enabled: false, language: null };
      }
      const isNone = Boolean(track.isNoneTrack) || track.trackType === 'NONE';
      const lang = typeof track.bcp47 === 'string' ? track.bcp47 : null;
      return { enabled: !isNone, language: lang };
    } catch {
      return { enabled: null, language: null };
    }
  };

  const readMetadata = (): NetflixBridgeMetadata => {
    const player = getActiveVideoPlayer();
    let videoId: string | null = getVideoIdFromUrl();
    if (!videoId && player?.getMovieId) {
      try {
        const movieId = player.getMovieId();
        if (movieId !== undefined && movieId !== null) {
          videoId = String(movieId);
        }
      } catch {
        // Ignore player lookup errors
      }
    }

    let showTitle: string | null = null;
    let season: number | null = null;
    let episode: number | null = null;
    let episodeTitle: string | null = null;

    if (videoId) {
      try {
        const videos = win.netflix?.falcorCache?.videos;
        const videoNode = videos?.[videoId];
        if (videoNode) {
          episodeTitle = extractStringValue(videoNode.title);
          const summary = videoNode.summary as Record<string, unknown> | undefined;
          if (!episodeTitle && summary) {
            episodeTitle = extractStringValue(summary.title);
          }

          const episodeNum =
            extractNumberValue(videoNode.episode) ??
            extractNumberValue((videoNode.episodeNumber as unknown) ?? null);
          if (episodeNum !== null) {
            episode = episodeNum;
          }

          const seasonNum =
            extractNumberValue(videoNode.season) ??
            extractNumberValue((videoNode.seasonNumber as unknown) ?? null);
          if (seasonNum !== null) {
            season = seasonNum;
          }

          // Inspect show reference (Falcor $type: "ref")
          const ancestor = videoNode.ancestor ?? videoNode.show;
          if (ancestor && typeof ancestor === 'object' && 'value' in ancestor) {
            const refPath = (ancestor as { value?: unknown }).value;
            if (Array.isArray(refPath) && refPath[0] === 'videos' && refPath[1]) {
              const showNode = videos?.[String(refPath[1])];
              showTitle = extractStringValue(showNode?.title);
            }
          }

          // Season reference fallback for season number
          const seasonRef = videoNode.season;
          if (season === null && seasonRef && typeof seasonRef === 'object' && 'value' in seasonRef) {
            const refPath = (seasonRef as { value?: unknown }).value;
            if (Array.isArray(refPath) && refPath[0] === 'videos' && refPath[1]) {
              const seasonNode = videos?.[String(refPath[1])];
              season =
                extractNumberValue(seasonNode?.number) ??
                extractNumberValue(seasonNode?.seq) ??
                extractNumberValue(seasonNode?.seasonNumber);
            }
          }
        }
      } catch {
        // Falcor cache layout can vary across Netflix builds
      }
    }

    const trackStatus = readTrackStatus();
    return {
      videoId,
      showTitle,
      season,
      episode,
      episodeTitle,
      subtitlesEnabled: trackStatus.enabled,
      subtitleLanguage: trackStatus.language,
    };
  };

  const inspectPotentialTtml = (text: string, url: string): void => {
    if (!text || text.length < 40) {
      return;
    }
    const looksLikeTtml =
      (text.includes('<tt') && text.includes('</tt>')) ||
      (/timedtext|nflxvideo|subtitle/i.test(url) && text.includes('<p ') && text.includes('begin='));
    if (!looksLikeTtml) {
      return;
    }
    if (!isEnglishTtml(text)) {
      return;
    }
    const cues = parseTtml(text);
    if (cues.length === 0) {
      return;
    }

    const videoId = getVideoIdFromUrl();
    cachedVideoId = videoId;
    cachedCues = cues;

    postToContent({
      source: BRIDGE_SOURCE,
      type: 'TTML_CUES',
      videoId,
      cues,
    });
  };

  // Intercept window.fetch safely without disrupting Netflix requests
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await originalFetch(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const contentType = response.headers.get('content-type') ?? '';
      const maybeSubtitle =
        /xml|ttml|dfxp|text/i.test(contentType) || /timedtext|nflxvideo|\?o=/i.test(url);

      if (maybeSubtitle && response.ok) {
        const cloned = response.clone();
        const text = await cloned.text();
        inspectPotentialTtml(text, url);
      }
    } catch {
      // Never interfere with Netflix's own fetch lifecycle
    }
    return response;
  };

  // Intercept XMLHttpRequest safely
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest & { __cfsUrl?: string },
    method: string,
    url: string | URL,
    async: boolean = true,
    username?: string | null,
    password?: string | null,
  ): void {
    this.__cfsUrl = typeof url === 'string' ? url : url.href;
    return originalOpen.call(this, method, url, async, username, password);
  };

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest & { __cfsUrl?: string },
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') {
          inspectPotentialTtml(this.responseText, this.__cfsUrl ?? '');
        }
      } catch {
        // Ignore XHR inspection errors
      }
    });
    return originalSend.call(this, body);
  };

  // Handle commands from the isolated content script
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || !isContentToBridgeMessage(event.data)) {
      return;
    }

    const msg = event.data;
    if (msg.type === 'SEEK_REQUEST') {
      let ok = false;
      try {
        const player = getActiveVideoPlayer();
        if (player?.seek) {
          player.seek(Math.max(0, Math.round(msg.timeMs)));
          ok = true;
        }
      } catch {
        ok = false;
      }
      postToContent({
        source: BRIDGE_SOURCE,
        type: 'SEEK_RESULT',
        requestId: msg.requestId,
        ok,
      });
      return;
    }

    if (msg.type === 'METADATA_REQUEST') {
      const metadata = readMetadata();
      postToContent({
        source: BRIDGE_SOURCE,
        type: 'METADATA_RESPONSE',
        metadata,
      });
      postToContent({
        source: BRIDGE_SOURCE,
        type: 'SUBTITLE_TRACK_STATUS',
        enabled: metadata.subtitlesEnabled,
        language: metadata.subtitleLanguage,
      });

      // Replay cached TTML cues if content script initialized after interception
      if (
        cachedCues.length > 0 &&
        (!metadata.videoId || !cachedVideoId || metadata.videoId === cachedVideoId)
      ) {
        postToContent({
          source: BRIDGE_SOURCE,
          type: 'TTML_CUES',
          videoId: cachedVideoId,
          cues: cachedCues,
        });
      }
    }
  });
}
