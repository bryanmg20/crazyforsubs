chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error: unknown) => {
    console.error('[CrazyForSubs] Failed to configure side panel behavior:', error);
  });
