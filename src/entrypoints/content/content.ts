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
import { NetflixSubtitleOverlay } from '../../adapters/netflix/subtitleOverlay';
import { PracticeController } from '../../application/practiceController';
import { DEFAULT_SETTINGS, type EpisodeRef, type Settings } from '../../domain/models';

function isExtensionContextValid(): boolean {
  try {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function isContextInvalidatedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /extension context invalidated/i.test(message);
}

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
  if (!isExtensionContextValid()) {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'GET_SETTINGS',
    } satisfies ExtensionMessage)) as SettingsResponse | undefined;
    if (response?.ok) {
      return response.settings;
    }
  } catch {
    // Fall back to defaults if service worker is waking up or context was invalidated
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
  if (!isExtensionContextValid()) {
    return;
  }

  const initialSettings = await fetchInitialSettings();
  if (!isExtensionContextValid()) {
    return;
  }

  const player = new NetflixPlayerAdapter();
  const subtitles = new NetflixSubtitleAdapter();
  const overlay = new NetflixSubtitleOverlay();
  const detector = new NetflixEpisodeDetector();
  const controller = new PracticeController(player, subtitles, initialSettings);

  let disposed = false;
  let activeRequestToken = 0;
  let lastLoadedEpisodeId: string | null = null;
  let lastVideoId: string | null = null;
  let manualSelectionVideoId: string | null = null;
  const retryTimers: number[] = [];

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (disposed || !isExtensionContextValid()) {
      disposeAll();
      return;
    }
    const mode = controller.getSettings().mode;
    if (mode === 'off') {
      return;
    }
    if (isEditableTarget(event.target)) {
      return;
    }

    const command = mapKeyEventToCommand(event);
    if (!command) {
      return;
    }
    // In Watch mode, only intercept alignment nudges so Netflix controls work normally
    if (mode === 'watch' && command.kind !== 'NUDGE_ALIGNMENT') {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    executeCommand(controller, command);
  };

  const disposeAll = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const timer of retryTimers) {
      window.clearTimeout(timer);
    }
    retryTimers.length = 0;
    window.removeEventListener('keydown', handleKeyDown, true);
    detector.dispose();
    overlay.dispose();
    player.dispose();
    subtitles.dispose();
    controller.dispose();
  };

  const getCurrentVideoId = (): string | null => {
    const match = window.location.pathname.match(/\/watch\/(\d+)/);
    return match ? match[1] : null;
  };

  const loadEpisode = async (episode: EpisodeRef | null, season: number, epNum: number) => {
    if (disposed || !isExtensionContextValid()) {
      disposeAll();
      return;
    }

    activeRequestToken += 1;
    const token = activeRequestToken;
    controller.setEpisodeLoading(episode);

    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'LOAD_EPISODE',
        season,
        episode: epNum,
      } satisfies ExtensionMessage)) as LoadEpisodeResponse | undefined;

      if (disposed || token !== activeRequestToken) {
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
      detector.requestMetadata(true);
    } catch (error) {
      if (isContextInvalidatedError(error) || !isExtensionContextValid()) {
        disposeAll();
        return;
      }
      if (token !== activeRequestToken) {
        return;
      }
      controller.setEpisodeError(error instanceof Error ? error.message : String(error));
    }
  };

  controller.subscribe((snapshot) => {
    if (disposed || !isExtensionContextValid()) {
      disposeAll();
      return;
    }
    overlay.render(snapshot);
    const message: ExtensionMessage = { type: 'STATE_SNAPSHOT', snapshot };
    try {
      chrome.runtime.sendMessage(message).catch((error: unknown) => {
        if (isContextInvalidatedError(error) || !isExtensionContextValid()) {
          disposeAll();
        }
        // Side Panel may be closed; ignore missing receiver error
      });
    } catch (error) {
      if (isContextInvalidatedError(error) || !isExtensionContextValid()) {
        disposeAll();
      }
    }
  });

  detector.subscribe((result) => {
    if (disposed || !isExtensionContextValid()) {
      disposeAll();
      return;
    }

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

  window.addEventListener('keydown', handleKeyDown, true);

  chrome.runtime.onMessage.addListener((rawMessage: unknown, _sender, sendResponse) => {
    if (disposed || !isExtensionContextValid()) {
      disposeAll();
      return false;
    }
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
          if (!disposed) {
            sendResponse({ ok: true, snapshot: controller.getSnapshot() });
          }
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
  detector.requestMetadata(true);
  retryTimers.push(window.setTimeout(() => !disposed && detector.requestMetadata(true), 300));
  retryTimers.push(window.setTimeout(() => !disposed && detector.requestMetadata(true), 1000));
}

void startContentScript();
