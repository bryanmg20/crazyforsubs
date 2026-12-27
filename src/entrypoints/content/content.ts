import {
  isExtensionMessage,
  type ExtensionMessage,
  type LoadEpisodeResponse,
  type PracticeCommand,
  type SettingsResponse,
} from '../../adapters/chrome/messages';
import { NetflixEpisodeDetector } from '../../adapters/netflix/episodeDetector';
import { NetflixPlayerAdapter } from '../../adapters/netflix/playerAdapter';
import { NetflixSubtitleAdapter } from '../../adapters/netflix/subtitleAdapter';
import { PracticeController } from '../../application/practiceController';
import { DEFAULT_SETTINGS, type EpisodeRef, type Settings } from '../../domain/models';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable || target.closest('[contenteditable="true"]') !== null;
}

function mapKeyEventToCommand(event: KeyboardEvent): PracticeCommand | null {
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }

  if (event.shiftKey) {
    if (event.key === 'ArrowUp') {
      return { kind: 'NUDGE_ALIGNMENT', delta: -1 };
    }
    if (event.key === 'ArrowDown') {
      return { kind: 'NUDGE_ALIGNMENT', delta: 1 };
    }
    return null;
  }

  const key = event.key.toLowerCase();
  switch (key) {
    case 'r':
      return { kind: 'REPEAT' };
    case 'n':
    case 'enter':
      return { kind: 'NEXT' };
    case 'b':
      return { kind: 'PREVIOUS' };
    case 'v':
      return { kind: 'TOGGLE_REVEAL' };
    default:
      return null;
  }
}

async function fetchInitialSettings(): Promise<Settings> {
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'GET_SETTINGS',
    } satisfies ExtensionMessage)) as SettingsResponse | undefined;
    if (response?.ok) {
      return response.settings;
    }
  } catch {
    // Fall back to defaults if service worker is waking up
  }
  return { ...DEFAULT_SETTINGS };
}

function executeCommand(controller: PracticeController, command: PracticeCommand): void {
  switch (command.kind) {
    case 'REPEAT':
      void controller.repeat();
      break;
    case 'NEXT':
      void controller.next();
      break;
    case 'PREVIOUS':
      void controller.previous();
      break;
    case 'TOGGLE_REVEAL':
      controller.toggleReveal();
      break;
    case 'NUDGE_ALIGNMENT':
      controller.nudgeAlignment(command.delta);
      break;
  }
}

async function startContentScript(): Promise<void> {
  const initialSettings = await fetchInitialSettings();

  const player = new NetflixPlayerAdapter();
  const subtitles = new NetflixSubtitleAdapter();
  const detector = new NetflixEpisodeDetector();
  const controller = new PracticeController(player, subtitles, initialSettings);

  let activeRequestToken = 0;
  let lastLoadedEpisodeId: string | null = null;
  let lastVideoId: string | null = null;
  let manualSelectionVideoId: string | null = null;

  const getCurrentVideoId = (): string | null => {
    const match = window.location.pathname.match(/\/watch\/(\d+)/);
    return match ? match[1] : null;
  };

  const loadEpisode = async (episode: EpisodeRef | null, season: number, epNum: number) => {
    activeRequestToken += 1;
    const token = activeRequestToken;
    controller.setEpisodeLoading(episode);

    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'LOAD_EPISODE',
        season,
        episode: epNum,
      } satisfies ExtensionMessage)) as LoadEpisodeResponse | undefined;

      if (token !== activeRequestToken) {
        return;
      }

      if (!response) {
        controller.setEpisodeError('Background service worker did not respond.');
        return;
      }

      if (!response.ok) {
        controller.setEpisodeError(response.error);
        return;
      }

      lastLoadedEpisodeId = response.episode.episodeId;
      controller.setEpisodeData(response.episode, response.lines);
      detector.requestMetadata();
    } catch (error) {
      if (token !== activeRequestToken) {
        return;
      }
      controller.setEpisodeError(error instanceof Error ? error.message : String(error));
    }
  };

  controller.subscribe((snapshot) => {
    const message: ExtensionMessage = { type: 'STATE_SNAPSHOT', snapshot };
    chrome.runtime.sendMessage(message).catch(() => {
      // Side Panel may be closed; ignore missing receiver error
    });
  });

  detector.subscribe((result) => {
    if (result.kind === 'not_friends') {
      const currentVideoId = getCurrentVideoId();
      if (currentVideoId !== null && currentVideoId === manualSelectionVideoId) {
        return;
      }
      lastLoadedEpisodeId = null;
      lastVideoId = null;
      manualSelectionVideoId = null;
      controller.clearSubtitleTrack();
      controller.setEpisodeNotFriends();
      return;
    }

    if (result.kind === 'friends') {
      const videoChanged = result.videoId !== null && result.videoId !== lastVideoId;
      if (videoChanged) {
        lastVideoId = result.videoId;
        manualSelectionVideoId = null;
        controller.clearSubtitleTrack();
        subtitles.resetForNewEpisode();
      }
      if (result.episode.episodeId !== lastLoadedEpisodeId || videoChanged) {
        void loadEpisode(result.episode, result.episode.season, result.episode.episode);
      }
    }
  });

  window.addEventListener(
    'keydown',
    (event: KeyboardEvent) => {
      if (!controller.getSettings().practiceEnabled) {
        return;
      }
      if (isEditableTarget(event.target)) {
        return;
      }

      const command = mapKeyEventToCommand(event);
      if (!command) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      executeCommand(controller, command);
    },
    true,
  );

  chrome.runtime.onMessage.addListener((rawMessage: unknown, _sender, sendResponse) => {
    if (!isExtensionMessage(rawMessage)) {
      return false;
    }

    switch (rawMessage.type) {
      case 'PRACTICE_COMMAND':
        executeCommand(controller, rawMessage.command);
        sendResponse({ ok: true });
        return false;

      case 'UPDATE_SETTINGS':
        controller.updateSettings(rawMessage.patch);
        sendResponse({ ok: true, settings: controller.getSettings() });
        return false;

      case 'MANUAL_SELECT_EPISODE':
        void (async () => {
          manualSelectionVideoId = getCurrentVideoId();
          await loadEpisode(null, rawMessage.season, rawMessage.episode);
          sendResponse({ ok: true, snapshot: controller.getSnapshot() });
        })();
        return true;

      case 'GET_ACTIVE_STATE':
        sendResponse({ ok: true, snapshot: controller.getSnapshot() });
        return false;

      default:
        return false;
    }
  });

  // Trigger early metadata checks while Netflix's player finishes booting
  detector.requestMetadata();
  window.setTimeout(() => detector.requestMetadata(), 300);
  window.setTimeout(() => detector.requestMetadata(), 1000);
}

void startContentScript();
