import type { LoadedEpisodeResult } from '../../application/loadEpisode';
import type { StoragePort } from '../../application/ports';
import type {
  EpisodeRef,
  PracticeSnapshot,
  Settings,
  TranscriptLine,
} from '../../domain/models';

export type PracticeCommand =
  | { kind: 'REPEAT' }
  | { kind: 'NEXT' }
  | { kind: 'PREVIOUS' }
  | { kind: 'TOGGLE_REVEAL' }
  | { kind: 'NUDGE_ALIGNMENT'; delta: -1 | 1 };

export type ExtensionMessage =
  | { type: 'LOAD_EPISODE'; season: number; episode: number }
  | { type: 'GET_SETTINGS' }
  | { type: 'UPDATE_SETTINGS'; patch: Partial<Settings> }
  | { type: 'PRACTICE_COMMAND'; command: PracticeCommand }
  | { type: 'STATE_SNAPSHOT'; snapshot: PracticeSnapshot }
  | { type: 'MANUAL_SELECT_EPISODE'; season: number; episode: number }
  | { type: 'GET_ACTIVE_STATE' };

export type LoadEpisodeResponse =
  | { ok: true; episode: EpisodeRef; lines: TranscriptLine[]; fromCache: boolean }
  | { ok: false; error: string };

export type SettingsResponse =
  | { ok: true; settings: Settings }
  | { ok: false; error: string };

export type SnapshotResponse =
  | { ok: true; snapshot: PracticeSnapshot }
  | { ok: false; error: string };

export type AckResponse = { ok: true } | { ok: false; error: string };

const MESSAGE_TYPES = new Set<ExtensionMessage['type']>([
  'LOAD_EPISODE',
  'GET_SETTINGS',
  'UPDATE_SETTINGS',
  'PRACTICE_COMMAND',
  'STATE_SNAPSHOT',
  'MANUAL_SELECT_EPISODE',
  'GET_ACTIVE_STATE',
]);

export function isPracticeCommand(value: unknown): value is PracticeCommand {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const cmd = value as { kind?: unknown; delta?: unknown };
  switch (cmd.kind) {
    case 'REPEAT':
    case 'NEXT':
    case 'PREVIOUS':
    case 'TOGGLE_REVEAL':
      return true;
    case 'NUDGE_ALIGNMENT':
      return cmd.delta === -1 || cmd.delta === 1;
    default:
      return false;
  }
}

export function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const msg = value as Record<string, unknown>;
  if (typeof msg.type !== 'string' || !MESSAGE_TYPES.has(msg.type as ExtensionMessage['type'])) {
    return false;
  }

  switch (msg.type) {
    case 'LOAD_EPISODE':
    case 'MANUAL_SELECT_EPISODE':
      return typeof msg.season === 'number' && typeof msg.episode === 'number';
    case 'GET_SETTINGS':
    case 'GET_ACTIVE_STATE':
      return true;
    case 'UPDATE_SETTINGS':
      return typeof msg.patch === 'object' && msg.patch !== null;
    case 'PRACTICE_COMMAND':
      return isPracticeCommand(msg.command);
    case 'STATE_SNAPSHOT':
      return typeof msg.snapshot === 'object' && msg.snapshot !== null;
    default:
      return false;
  }
}

export interface BackgroundRouterDeps {
  loadEpisode: (query: { season: number; episode: number }) => Promise<LoadedEpisodeResult>;
  storage: Pick<StoragePort, 'getSettings' | 'saveSettings'>;
  broadcastSettingsUpdated?: (settings: Settings) => Promise<void>;
}

export function createBackgroundMessageHandler(deps: BackgroundRouterDeps) {
  return async (
    message: ExtensionMessage,
  ): Promise<LoadEpisodeResponse | SettingsResponse | AckResponse | null> => {
    try {
      switch (message.type) {
        case 'LOAD_EPISODE': {
          const result = await deps.loadEpisode({
            season: message.season,
            episode: message.episode,
          });
          return {
            ok: true,
            episode: result.episode,
            lines: result.lines,
            fromCache: result.fromCache,
          };
        }

        case 'GET_SETTINGS': {
          const settings = await deps.storage.getSettings();
          return { ok: true, settings };
        }

        case 'UPDATE_SETTINGS': {
          const current = await deps.storage.getSettings();
          const merged: Settings = { ...current, ...message.patch };
          await deps.storage.saveSettings(merged);
          const saved = await deps.storage.getSettings();
          if (deps.broadcastSettingsUpdated) {
            await deps.broadcastSettingsUpdated(saved);
          }
          return { ok: true, settings: saved };
        }

        default:
          return null;
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
