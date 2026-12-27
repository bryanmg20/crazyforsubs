import {
  createBackgroundMessageHandler,
  isExtensionMessage,
  type ExtensionMessage,
} from '../../adapters/chrome/messages';
import { ChromeStorageAdapter } from '../../adapters/chrome/storage';
import { LivesInABoxRepository } from '../../adapters/livesinabox/repository';
import { LoadEpisodeUseCase } from '../../application/loadEpisode';
import type { Settings } from '../../domain/models';

function configureSidePanel(): void {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error: unknown) => {
      console.error('[CrazyForSubs] Failed to configure side panel behavior:', error);
    });
}

async function broadcastSettingsToNetflixTabs(settings: Settings): Promise<void> {
  const tabs = await chrome.tabs.query({ url: 'https://www.netflix.com/*' });
  const message: ExtensionMessage = { type: 'UPDATE_SETTINGS', patch: settings };

  for (const tab of tabs) {
    if (typeof tab.id !== 'number') {
      continue;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, message);
    } catch {
      // Tab may not have a loaded content script yet (e.g. discarded tab)
    }
  }
}

function handleMessage(message: ExtensionMessage) {
  // Instantiate ephemeral dependencies per event; zero persistent top-level state.
  const storage = new ChromeStorageAdapter();
  const repository = new LivesInABoxRepository();
  const loadEpisodeUseCase = new LoadEpisodeUseCase(repository, storage);

  const router = createBackgroundMessageHandler({
    loadEpisode: (query) => loadEpisodeUseCase.execute(query),
    storage,
    broadcastSettingsUpdated: broadcastSettingsToNetflixTabs,
  });

  return router(message);
}

configureSidePanel();

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel();
});

chrome.runtime.onMessage.addListener((rawMessage: unknown, _sender, sendResponse) => {
  if (!isExtensionMessage(rawMessage)) {
    return false;
  }

  // Only handle background-owned messages so Side Panel / content listeners handle theirs
  if (
    rawMessage.type !== 'LOAD_EPISODE' &&
    rawMessage.type !== 'GET_SETTINGS' &&
    rawMessage.type !== 'UPDATE_SETTINGS'
  ) {
    return false;
  }

  (async () => {
    const response = await handleMessage(rawMessage);
    if (response !== null) {
      sendResponse(response);
    }
  })();

  return true;
});
