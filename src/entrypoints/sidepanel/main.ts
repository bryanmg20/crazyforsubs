import {
  isExtensionMessage,
  type ExtensionMessage,
  type PracticeCommand,
  type SettingsResponse,
  type SnapshotResponse,
} from '../../adapters/chrome/messages';
import { listEpisodesBySeason, listSeasons } from '../../domain/episodeCatalog';
import {
  DEFAULT_SETTINGS,
  isExtensionMode,
  type ExtensionMode,
  type PracticeSnapshot,
  type Settings,
  type SyncStatus,
} from '../../domain/models';

const STATUS_LABELS: Record<SyncStatus, string> = {
  idle: 'Open Friends on Netflix',
  loading: 'Loading...',
  ready: 'Ready',
  missing_subtitles: 'Enable English subtitles in Netflix',
  not_friends: 'Open Friends on Netflix',
  error: 'Error',
};

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required Side Panel element: #${id}`);
  }
  return el as T;
}

const elModeButtons = [...document.querySelectorAll<HTMLButtonElement>('.mode-btn')];
const elEpisodeBadge = requireElement<HTMLElement>('episode-badge');
const elSyncStatus = requireElement<HTMLElement>('sync-status');
const elErrorBanner = requireElement<HTMLElement>('error-banner');
const elSeasonSelect = requireElement<HTMLSelectElement>('season-select');
const elEpisodeSelect = requireElement<HTMLSelectElement>('episode-select');
const elLoadEpisodeBtn = requireElement<HTMLButtonElement>('btn-load-episode');

const elFragmentHidden = requireElement<HTMLElement>('fragment-hidden');
const elHiddenHint = requireElement<HTMLElement>('hidden-hint');
const elFragmentRevealed = requireElement<HTMLElement>('fragment-revealed');
const elFallbackRow = requireElement<HTMLElement>('fallback-badge-row');
const elFragmentLines = requireElement<HTMLElement>('fragment-lines');
const elRevealBtn = requireElement<HTMLButtonElement>('btn-reveal');
const elHideBtn = requireElement<HTMLButtonElement>('btn-hide');
const elAlignmentIndicator = requireElement<HTMLElement>('alignment-indicator');
const elNudgeUpBtn = requireElement<HTMLButtonElement>('btn-nudge-up');
const elNudgeDownBtn = requireElement<HTMLButtonElement>('btn-nudge-down');

const elPrevBtn = requireElement<HTMLButtonElement>('btn-prev');
const elRepeatBtn = requireElement<HTMLButtonElement>('btn-repeat');
const elNextBtn = requireElement<HTMLButtonElement>('btn-next');
const elOverlayToggle = requireElement<HTMLInputElement>('toggle-overlay');
const elShowSpeakerToggle = requireElement<HTMLInputElement>('toggle-speaker');
const elAutoPauseToggle = requireElement<HTMLInputElement>('toggle-autopause');
const elHideTextToggle = requireElement<HTMLInputElement>('toggle-hide-text');
const elRowAutoPause = requireElement<HTMLElement>('row-autopause');
const elRowHideText = requireElement<HTMLElement>('row-hide-text');
const elSpeedBlock = requireElement<HTMLElement>('speed-block');
const elBufferBlock = requireElement<HTMLElement>('buffer-block');
const elSpeedButtons = [...document.querySelectorAll<HTMLButtonElement>('.speed-btn')];
const elBufferSlider = requireElement<HTMLInputElement>('buffer-slider');
const elBufferValue = requireElement<HTMLOutputElement>('buffer-value');

let currentSettings: Settings = { ...DEFAULT_SETTINGS };
let currentSnapshot: PracticeSnapshot | null = null;
let activeNetflixTabId: number | null = null;
let lastSyncedEpisodeId: string | null = null;

function isNetflixWatchUrl(url: string | undefined): boolean {
  return typeof url === 'string' && /^https:\/\/www\.netflix\.com\/watch\//.test(url);
}

function isEditableOrInteractiveForEnter(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable || target.closest('[contenteditable="true"]') !== null) {
    return true;
  }
  if (key === 'enter' && (tag === 'BUTTON' || tag === 'SUMMARY')) {
    return true;
  }
  return false;
}

function mapShortcut(event: KeyboardEvent): PracticeCommand | null {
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

  switch (event.key.toLowerCase()) {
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

function populateSeasons(): void {
  const seasons = listSeasons();
  elSeasonSelect.innerHTML = '';
  for (const season of seasons) {
    const option = document.createElement('option');
    option.value = String(season);
    option.textContent = `Season ${season}`;
    elSeasonSelect.appendChild(option);
  }
  populateEpisodes(seasons[0] ?? 1);
}

function populateEpisodes(season: number): void {
  const episodes = listEpisodesBySeason(season);
  elEpisodeSelect.innerHTML = '';
  for (const ep of episodes) {
    const option = document.createElement('option');
    option.value = String(ep.episode);
    option.textContent = `E${String(ep.episode).padStart(2, '0')} · ${ep.title}`;
    elEpisodeSelect.appendChild(option);
  }
}

function renderSettings(settings: Settings): void {
  currentSettings = { ...settings };
  const isPractice = settings.mode === 'practice';
  const isOff = settings.mode === 'off';

  for (const button of elModeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === settings.mode));
  }

  elOverlayToggle.checked = settings.showOverlay;
  elShowSpeakerToggle.checked = settings.showSpeaker;
  elAutoPauseToggle.checked = settings.autoPause;
  elHideTextToggle.checked = settings.hideText;
  elBufferSlider.value = String(settings.endBufferMs);
  elBufferValue.textContent = `${settings.endBufferMs} ms`;

  // Disable practice-only controls when in Watch or Off mode
  elPrevBtn.disabled = !isPractice;
  elRepeatBtn.disabled = !isPractice;
  elNextBtn.disabled = !isPractice;
  elAutoPauseToggle.disabled = !isPractice;
  elHideTextToggle.disabled = !isPractice;
  elBufferSlider.disabled = !isPractice;
  elRowAutoPause.classList.toggle('is-disabled', !isPractice);
  elRowHideText.classList.toggle('is-disabled', !isPractice);
  elSpeedBlock.classList.toggle('is-disabled', !isPractice);
  elBufferBlock.classList.toggle('is-disabled', !isPractice);
  elNudgeUpBtn.disabled = isOff;
  elNudgeDownBtn.disabled = isOff;

  for (const button of elSpeedButtons) {
    const rate = Number.parseFloat(button.dataset.rate ?? '1');
    button.disabled = !isPractice;
    button.setAttribute('aria-pressed', String(Math.abs(rate - settings.playbackRate) < 0.001));
  }
}

function renderDisconnectedState(): void {
  currentSnapshot = null;
  lastSyncedEpisodeId = null;
  elEpisodeBadge.textContent = 'No episode detected';
  elSyncStatus.dataset.status = 'idle';
  elSyncStatus.textContent = 'Open Friends on Netflix';
  elErrorBanner.hidden = true;
  elFragmentHidden.hidden = false;
  elHiddenHint.textContent = 'Open a Friends episode on Netflix to start.';
  elRevealBtn.hidden = true;
  elFragmentRevealed.hidden = true;
  elAlignmentIndicator.textContent = 'Line — / —';
}

function renderSnapshot(snapshot: PracticeSnapshot): void {
  currentSnapshot = snapshot;
  renderSettings(snapshot.settings);

  if (snapshot.episode) {
    elEpisodeBadge.textContent = `${snapshot.episode.episodeId} · ${snapshot.episode.title}`;
    if (snapshot.episode.episodeId !== lastSyncedEpisodeId) {
      lastSyncedEpisodeId = snapshot.episode.episodeId;
      elSeasonSelect.value = String(snapshot.episode.season);
      populateEpisodes(snapshot.episode.season);
      elEpisodeSelect.value = String(snapshot.episode.episode);
    }
  } else {
    lastSyncedEpisodeId = null;
    elEpisodeBadge.textContent = 'No episode detected';
  }

  elSyncStatus.dataset.status = snapshot.status;
  elSyncStatus.textContent = STATUS_LABELS[snapshot.status] ?? snapshot.status;

  if (snapshot.status === 'error' && snapshot.errorMessage) {
    elErrorBanner.textContent = snapshot.errorMessage;
    elErrorBanner.hidden = false;
  } else {
    elErrorBanner.hidden = true;
  }

  const { mode, hideText, showSpeaker } = snapshot.settings;

  if (mode === 'off') {
    elFragmentHidden.hidden = false;
    elFragmentRevealed.hidden = true;
    elRevealBtn.hidden = true;
    elHiddenHint.textContent = 'Subtitles restored to Netflix native.';
    elAlignmentIndicator.textContent =
      snapshot.totalLines > 0 ? `Line — / ${snapshot.totalLines}` : 'Line — / —';
    return;
  }

  const fragment = snapshot.currentFragment;
  if (!fragment) {
    if (mode === 'watch' || !hideText) {
      elFragmentHidden.hidden = true;
      elFragmentRevealed.hidden = false;
      elFallbackRow.hidden = true;
      elHideBtn.hidden = true;
      elFragmentLines.innerHTML = '';
      const placeholder = document.createElement('p');
      placeholder.className = 'hidden-hint';
      placeholder.textContent = 'Waiting for subtitle cues...';
      elFragmentLines.appendChild(placeholder);
    } else {
      elFragmentHidden.hidden = false;
      elFragmentRevealed.hidden = true;
      elRevealBtn.hidden = false;
      elHiddenHint.textContent = 'Hidden for dictation — press V to reveal';
    }
    elAlignmentIndicator.textContent =
      snapshot.totalLines > 0 ? `Line — / ${snapshot.totalLines}` : 'Line — / —';
    return;
  }

  const showText = mode === 'watch' || snapshot.isRevealed || !hideText;
  elFragmentHidden.hidden = showText;
  elFragmentRevealed.hidden = !showText;
  elRevealBtn.hidden = mode !== 'practice';
  elHideBtn.hidden = mode !== 'practice' || !hideText;

  if (!showText) {
    elHiddenHint.textContent = 'Hidden for dictation — press V to reveal';
  } else {
    const linesToShow =
      snapshot.activeDisplayLines.length > 0 ? snapshot.activeDisplayLines : snapshot.displayLines;
    elFallbackRow.hidden = !fragment.isFallback;
    elFragmentLines.innerHTML = '';
    for (const line of linesToShow) {
      const p = document.createElement('p');
      p.className = 'fragment-line';
      if (showSpeaker && line.speaker) {
        const speaker = document.createElement('span');
        speaker.className = 'speaker-label';
        speaker.textContent = `${line.speaker}:`;
        p.appendChild(speaker);
      }
      p.appendChild(document.createTextNode(line.text));
      elFragmentLines.appendChild(p);
    }
  }

  if (fragment.startLineIndex !== null && snapshot.totalLines > 0) {
    elAlignmentIndicator.textContent = `Line ${fragment.startLineIndex + 1} / ${snapshot.totalLines}`;
  } else if (snapshot.totalLines > 0) {
    elAlignmentIndicator.textContent = `Fallback · ${snapshot.totalLines} lines`;
  } else {
    elAlignmentIndicator.textContent = 'Line — / —';
  }
}

async function resolveActiveNetflixTab(): Promise<number | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && typeof tab.id === 'number' && isNetflixWatchUrl(tab.url)) {
    activeNetflixTabId = tab.id;
    return tab.id;
  }
  activeNetflixTabId = null;
  return null;
}

async function syncWithActiveTab(): Promise<void> {
  const tabId = await resolveActiveNetflixTab();
  if (tabId === null) {
    renderDisconnectedState();
    return;
  }

  try {
    const response = (await chrome.tabs.sendMessage(tabId, {
      type: 'GET_ACTIVE_STATE',
    } satisfies ExtensionMessage)) as SnapshotResponse | undefined;
    if (response?.ok) {
      renderSnapshot(response.snapshot);
    } else {
      renderDisconnectedState();
    }
  } catch {
    renderDisconnectedState();
  }
}

async function sendCommand(command: PracticeCommand): Promise<void> {
  const tabId = activeNetflixTabId ?? (await resolveActiveNetflixTab());
  if (tabId === null) {
    return;
  }
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'PRACTICE_COMMAND',
      command,
    } satisfies ExtensionMessage);
  } catch {
    renderDisconnectedState();
  }
}

async function updateSettings(patch: Partial<Settings>): Promise<void> {
  renderSettings({ ...currentSettings, ...patch });
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      patch,
    } satisfies ExtensionMessage)) as SettingsResponse | undefined;
    if (response?.ok) {
      renderSettings(response.settings);
    }
  } catch {
    // Keep optimistic local UI state
  }
}

async function loadInitialSettings(): Promise<void> {
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'GET_SETTINGS',
    } satisfies ExtensionMessage)) as SettingsResponse | undefined;
    if (response?.ok) {
      renderSettings(response.settings);
    }
  } catch {
    renderSettings(DEFAULT_SETTINGS);
  }
}

async function handleManualLoad(): Promise<void> {
  const season = Number.parseInt(elSeasonSelect.value, 10);
  const episode = Number.parseInt(elEpisodeSelect.value, 10);
  if (!Number.isFinite(season) || !Number.isFinite(episode)) {
    return;
  }

  const tabId = activeNetflixTabId ?? (await resolveActiveNetflixTab());
  if (tabId === null) {
    elSyncStatus.dataset.status = 'idle';
    elSyncStatus.textContent = 'Open Friends on Netflix';
    return;
  }

  elSyncStatus.dataset.status = 'loading';
  elSyncStatus.textContent = 'Loading...';
  try {
    const response = (await chrome.tabs.sendMessage(tabId, {
      type: 'MANUAL_SELECT_EPISODE',
      season,
      episode,
    } satisfies ExtensionMessage)) as SnapshotResponse | undefined;
    if (response?.ok) {
      renderSnapshot(response.snapshot);
    }
  } catch {
    renderDisconnectedState();
  }
}

function wireEvents(): void {
  elSeasonSelect.addEventListener('change', () => {
    const season = Number.parseInt(elSeasonSelect.value, 10);
    if (Number.isFinite(season)) {
      populateEpisodes(season);
    }
  });

  elLoadEpisodeBtn.addEventListener('click', () => {
    void handleManualLoad();
  });

  for (const button of elModeButtons) {
    button.addEventListener('click', () => {
      const mode = button.dataset.mode;
      if (isExtensionMode(mode)) {
        const nextMode: ExtensionMode = mode;
        void updateSettings({
          mode: nextMode,
          practiceEnabled: nextMode === 'practice',
        });
      }
    });
  }

  elOverlayToggle.addEventListener('change', () => {
    void updateSettings({ showOverlay: elOverlayToggle.checked });
  });

  elShowSpeakerToggle.addEventListener('change', () => {
    void updateSettings({ showSpeaker: elShowSpeakerToggle.checked });
  });

  elAutoPauseToggle.addEventListener('change', () => {
    void updateSettings({ autoPause: elAutoPauseToggle.checked });
  });

  elHideTextToggle.addEventListener('change', () => {
    void updateSettings({ hideText: elHideTextToggle.checked });
  });

  for (const button of elSpeedButtons) {
    button.addEventListener('click', () => {
      const rate = Number.parseFloat(button.dataset.rate ?? '1');
      if (Number.isFinite(rate)) {
        void updateSettings({ playbackRate: rate });
      }
    });
  }

  elBufferSlider.addEventListener('input', () => {
    elBufferValue.textContent = `${elBufferSlider.value} ms`;
  });

  elBufferSlider.addEventListener('change', () => {
    const endBufferMs = Number.parseInt(elBufferSlider.value, 10);
    if (Number.isFinite(endBufferMs)) {
      void updateSettings({ endBufferMs });
    }
  });

  elRevealBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'TOGGLE_REVEAL' });
  });

  elHideBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'TOGGLE_REVEAL' });
  });

  elPrevBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'PREVIOUS' });
  });

  elRepeatBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'REPEAT' });
  });

  elNextBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'NEXT' });
  });

  elNudgeUpBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'NUDGE_ALIGNMENT', delta: -1 });
  });

  elNudgeDownBtn.addEventListener('click', () => {
    void sendCommand({ kind: 'NUDGE_ALIGNMENT', delta: 1 });
  });

  // Dual-focus keyboard shortcuts matching content script mode rules
  window.addEventListener('keydown', (event: KeyboardEvent) => {
    const mode = currentSnapshot?.settings.mode ?? currentSettings.mode;
    if (mode === 'off') {
      return;
    }

    const loweredKey = event.key.toLowerCase();
    if (isEditableOrInteractiveForEnter(event.target, loweredKey)) {
      return;
    }

    const command = mapShortcut(event);
    if (!command) {
      return;
    }
    if (mode === 'watch' && command.kind !== 'NUDGE_ALIGNMENT') {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    void sendCommand(command);
  });

  chrome.runtime.onMessage.addListener((rawMessage: unknown, sender) => {
    if (!isExtensionMessage(rawMessage)) {
      return false;
    }
    if (rawMessage.type === 'STATE_SNAPSHOT') {
      if (sender.tab?.id && activeNetflixTabId && sender.tab.id !== activeNetflixTabId) {
        return false;
      }
      if (sender.tab?.id && isNetflixWatchUrl(sender.tab.url)) {
        activeNetflixTabId = sender.tab.id;
      }
      renderSnapshot(rawMessage.snapshot);
    }
    return false;
  });

  chrome.tabs.onActivated.addListener(() => {
    void syncWithActiveTab();
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (
      (activeNetflixTabId === null || tabId === activeNetflixTabId) &&
      (changeInfo.url !== undefined || changeInfo.status === 'complete')
    ) {
      void syncWithActiveTab();
    }
  });
}

async function init(): Promise<void> {
  populateSeasons();
  wireEvents();
  await loadInitialSettings();
  await syncWithActiveTab();
}

void init();
