# AGENTS.md — CrazyForSubs

Guidance for AI agents and contributors working on **CrazyForSubs**.

## 1. Project Overview

**CrazyForSubs** is a Chrome Extension (Manifest V3) for practicing English dictation and shadowing while watching *Friends* on Netflix.

- **Scope:** *Friends* (Seasons 1–10) on Netflix, English audio/subtitles only.
- **Transcript source:** `https://www.livesinabox.com/friends/` (clean dialogue transcripts, replacing Netflix's SDH/abridged captions).
- **Core UX:** Zero-friction automatic episode detection on Netflix, full-sentence pausing (avoiding mid-sentence cuts), hidden-by-default text for dictation, and a Chrome Side Panel UI.
- **Functional Source of Truth:** Always read `SPEC.md` before implementing or modifying user-facing behavior. Do not expand scope (e.g., other shows, dictation input boxes, extra modes) without explicit approval.

## 2. Tech Stack & Language

- **Language:** TypeScript (strict mode)
- **Bundler:** Vite (minimal multi-entry config outputting the loadable extension to `dist/`)
- **Testing:** Vitest (`npm test`)
- **Types:** `@types/chrome`
- **Repository & UI Language:** **English only** for all code, comments, types, commit messages, docs, and Side Panel UI copy.

## 3. Architecture & Directory Layout (Hexagonal / Ports & Adapters)

CrazyForSubs follows a lightweight **Hexagonal Architecture (Ports & Adapters)**.

**Dependency rule (strict):** `entrypoints` → `adapters` → `application` → `domain`.
- `src/domain/` and `src/application/` must have **zero imports** from `chrome.*`, `window`/`document` DOM APIs, or `src/adapters/`.
- External integrations (Netflix DOM, `livesinabox.com`, `chrome.storage`) live behind TypeScript interfaces (Ports) in `src/application/ports.ts`.

```text
crazyforsubs/
├── manifest.json             # Manifest V3 definition (emitted into dist/)
├── src/
│   ├── domain/               # Pure core: models, HTML transcript parser, sentence grouper, aligner, 236-episode catalog (episodes.json)
│   ├── application/          # Use cases (LoadEpisode, PracticeController) + Port interfaces (ports.ts)
│   ├── adapters/             # Concrete implementations of Ports
│   │   ├── livesinabox/      # HTTP fetch adapter for livesinabox.com
│   │   ├── chrome/           # chrome.storage.local (with 30-episode LRU cache) + typed messaging adapters
│   │   └── netflix/          # MAIN-world page-bridge.ts (TTML, seek, metadata), <video> PlayerPort, DOM fallbacks, SPA episode detector
│   └── entrypoints/          # Chrome MV3 wiring & UI
│       ├── background/       # service-worker.ts
│       ├── content/          # content.ts (wires Netflix adapters + shortcuts)
│       └── sidepanel/        # index.html, styles.css, main.ts
├── tests/                    # Vitest unit tests covering src/domain/ and src/application/
├── AGENTS.md
└── SPEC.md
```

## 4. Chrome Manifest V3 Rules (Mandatory)

1. **Strict CSP & `MAIN`-World Bridge:** Never use `eval()`, `new Function()`, or inline `<script>` tags in extension pages or content scripts. Register the Netflix `MAIN`-world bridge (`page-bridge.ts`) statically in `manifest.json` (`"world": "MAIN"`) and communicate with the isolated content script via namespaced `window.postMessage`.
2. **Ephemeral Service Worker & Storage Quota:** Never store persistent state in top-level service worker variables. Persist cached transcripts, settings, and state in `chrome.storage.local`, and enforce an LRU cap (30 most recent episodes) on transcript cache entries so `unlimitedStorage` is not required.
3. **Side Panel Activation:** Do not define `default_popup` in `action`. Configure `"action": {}` and call `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` in the service worker.
4. **Async Chrome APIs:** Always use `async`/`await` instead of `.then()` chains. In `chrome.runtime.onMessage` listeners performing async work, wrap the body in an async IIFE and `return true` to keep the channel open.
5. **Minimal Permissions:** Request only `sidePanel`, `storage`, and `tabs`, plus `host_permissions` strictly scoped to `https://www.netflix.com/*` and `https://www.livesinabox.com/*`. (Do not rely on `activeTab` from the side panel.)
6. **Icons:** Never reference icon paths in `manifest.json` unless those exact PNG files exist in the build output. Omit icon fields until real assets are added.
7. **Resilient Netflix Selectors:** Netflix updates CSS class names periodically. Prefer standard `<video>` elements and `data-uia` attributes where available, and always include clean fallbacks when hiding or observing native subtitles.

## 5. Session Start & Linear Issue Workflow

Before writing code in any new session, follow this exact order:

1. Read `AGENTS.md` and `SPEC.md` first.
2. Check the linear implementation plan in GitHub Project #4 (`https://github.com/users/bryanmg20/projects/4`) and open issues (`gh issue list --state open`).
3. Work strictly **one issue at a time**: pick the lowest-numbered open issue whose `Depends on` issue is already closed, and stay strictly within that issue's scope.
4. Put pure logic in `src/domain/` and use-case orchestration in `src/application/`, covered by Vitest unit tests in `tests/` using in-memory test adapters.
5. Use strongly typed message contracts (in `src/adapters/chrome/messages.ts`) for all communication between `content`, `background`, and `sidepanel`.
6. After code changes, run:
   - `npm test` (Vitest unit tests)
   - `npm run build` (TypeScript type-check + Vite build to `dist/`)
7. Keep changes focused and atomic (no dead code or unused dependencies). Commit with a clear English message referencing the issue (e.g., `Closes #N`), and verify the issue is closed/updated in Project #4 before moving to the next issue.
