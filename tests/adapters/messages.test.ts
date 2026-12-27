import { describe, expect, it, vi } from 'vitest';
import {
  createBackgroundMessageHandler,
  isExtensionMessage,
  isPracticeCommand,
} from '../../src/adapters/chrome/messages';
import { DEFAULT_SETTINGS, type Settings } from '../../src/domain/models';

describe('chrome messages', () => {
  it('validates extension messages and practice commands with type guards', () => {
    expect(isPracticeCommand({ kind: 'REPEAT' })).toBe(true);
    expect(isPracticeCommand({ kind: 'NUDGE_ALIGNMENT', delta: -1 })).toBe(true);
    expect(isPracticeCommand({ kind: 'NUDGE_ALIGNMENT', delta: 5 })).toBe(false);
    expect(isPracticeCommand({ kind: 'UNKNOWN' })).toBe(false);

    expect(isExtensionMessage({ type: 'LOAD_EPISODE', season: 1, episode: 1 })).toBe(true);
    expect(isExtensionMessage({ type: 'LOAD_EPISODE', season: '1', episode: 1 })).toBe(false);
    expect(isExtensionMessage({ type: 'GET_SETTINGS' })).toBe(true);
    expect(isExtensionMessage({ type: 'UPDATE_SETTINGS', patch: { autoPause: false } })).toBe(
      true,
    );
    expect(
      isExtensionMessage({ type: 'PRACTICE_COMMAND', command: { kind: 'TOGGLE_REVEAL' } }),
    ).toBe(true);
    expect(isExtensionMessage({ type: 'INVALID' })).toBe(false);
    expect(isExtensionMessage(null)).toBe(false);
  });

  it('routes LOAD_EPISODE, GET_SETTINGS, and UPDATE_SETTINGS cleanly', async () => {
    let saved: Settings = { ...DEFAULT_SETTINGS };
    const broadcast = vi.fn(async () => undefined);
    const loadEpisode = vi.fn(async () => ({
      episode: {
        episodeId: 'S01E01',
        season: 1,
        episode: 1,
        title: 'The One Where Monica Gets a Roommate',
        url: 'season1/101pilot.htm',
      },
      lines: [{ index: 0, speaker: 'Monica', text: "There's nothing to tell!" }],
      fromCache: true,
    }));

    const handler = createBackgroundMessageHandler({
      loadEpisode,
      storage: {
        getSettings: async () => ({ ...saved }),
        saveSettings: async (next) => {
          saved = { ...next };
        },
      },
      broadcastSettingsUpdated: broadcast,
    });

    const loadRes = await handler({ type: 'LOAD_EPISODE', season: 1, episode: 1 });
    expect(loadRes).toMatchObject({ ok: true, fromCache: true });

    const getRes = await handler({ type: 'GET_SETTINGS' });
    expect(getRes).toEqual({ ok: true, settings: DEFAULT_SETTINGS });

    const updateRes = await handler({
      type: 'UPDATE_SETTINGS',
      patch: { playbackRate: 0.85, showSpeaker: true },
    });
    expect(updateRes).toEqual({
      ok: true,
      settings: { ...DEFAULT_SETTINGS, playbackRate: 0.85, showSpeaker: true },
    });
    expect(broadcast).toHaveBeenCalledTimes(1);

    const ignored = await handler({ type: 'GET_ACTIVE_STATE' });
    expect(ignored).toBeNull();
  });

  it('returns structured error response when loading fails', async () => {
    const handler = createBackgroundMessageHandler({
      loadEpisode: async () => {
        throw new Error('Network unreachable');
      },
      storage: {
        getSettings: async () => ({ ...DEFAULT_SETTINGS }),
        saveSettings: async () => undefined,
      },
    });

    const res = await handler({ type: 'LOAD_EPISODE', season: 1, episode: 1 });
    expect(res).toEqual({ ok: false, error: 'Network unreachable' });
  });
});
