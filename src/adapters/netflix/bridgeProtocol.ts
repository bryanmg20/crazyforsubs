import type { SubtitleCue } from '../../domain/models';

export const BRIDGE_SOURCE = 'crazyforsubs-bridge';
export const CONTENT_SOURCE = 'crazyforsubs-content';

export interface NetflixBridgeMetadata {
  videoId: string | null;
  showTitle: string | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  subtitlesEnabled: boolean | null;
  subtitleLanguage: string | null;
}

export type BridgeToContentMessage =
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'TTML_CUES';
      videoId: string | null;
      cues: SubtitleCue[];
    }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'SEEK_RESULT';
      requestId: string;
      ok: boolean;
    }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'METADATA_RESPONSE';
      metadata: NetflixBridgeMetadata;
    }
  | {
      source: typeof BRIDGE_SOURCE;
      type: 'SUBTITLE_TRACK_STATUS';
      enabled: boolean | null;
      language: string | null;
    };

export type ContentToBridgeMessage =
  | {
      source: typeof CONTENT_SOURCE;
      type: 'SEEK_REQUEST';
      requestId: string;
      timeMs: number;
    }
  | {
      source: typeof CONTENT_SOURCE;
      type: 'METADATA_REQUEST';
      includeCues?: boolean;
    };

export function isBridgeMessage(value: unknown): value is BridgeToContentMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { source?: unknown }).source === BRIDGE_SOURCE &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

export function isContentToBridgeMessage(value: unknown): value is ContentToBridgeMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { source?: unknown }).source === CONTENT_SOURCE &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}
