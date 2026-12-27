# SPEC.md — CrazyForSubs

Functional and technical specification for **CrazyForSubs** (v1 / MVP).

## 1. Goal & Scope

**CrazyForSubs** is a Chrome Extension (Manifest V3) designed for practicing English **dictation and shadowing** with *Friends* on Netflix.

Netflix's built-in English captions are often SDH (containing sound descriptions like `[laughs]`) or abridged compared to the spoken audio, and existing tools frequently pause mid-sentence because Netflix splits captions by screen-space rather than grammatical boundaries.

CrazyForSubs solves this with a **zero-friction** workflow:
1. Open any *Friends* episode on Netflix (with English audio and English captions enabled in Netflix so timing cues are available).
2. CrazyForSubs automatically detects the episode, loads the clean transcript from `livesinabox.com/friends/`, hides Netflix's visual captions, and aligns playback to **complete sentences**.
3. Practice fragment by fragment from the Chrome Side Panel or via keyboard shortcuts.

### In Scope (v1)
- *Friends* Seasons 1–10 (all 236 episodes) on `https://www.netflix.com/watch/*`.
- English transcripts from `https://www.livesinabox.com/friends/`.
- Unified fragment-based practice workflow (covering both dictation and shadowing via a text visibility toggle).
- Chrome Side Panel UI (English only).

### Out of Scope (v1)
- Any show or movie other than *Friends*.
- Built-in dictation text input box or word-by-word diff grading (the user writes externally).
- Translations, dual subtitles, or word definitions.
- Custom `.srt`/`.vtt` file uploads.

---

## 2. Core User Flows

### UF-1: Zero-Friction Episode Auto-Detection & Transcript Loading
1. User navigates to a *Friends* episode on `netflix.com/watch/*` (including SPA navigation between episodes without a full page reload).
2. The content script detects that the active title is *Friends* and extracts the Season and Episode number (preferring Netflix's internal player metadata via the `MAIN`-world bridge, with DOM fallbacks such as `S1:E1`, `T1:E1`, or episode title).
3. The service worker looks up the episode in the bundled 236-episode catalog (`src/domain/episodes.json` via `src/domain/episodeCatalog.ts`). For two-part Netflix episodes that share a single HTML file on `livesinabox.com`, both entries point to the shared URL with an optional `part?: 1 | 2` hint.
4. If cached in `chrome.storage.local`, it returns the parsed dialogue lines immediately; otherwise it fetches the episode HTML from `livesinabox.com`, parses and cleans it, caches it (with LRU eviction), and sends it to the content script and Side Panel.
5. **Fallbacks & Prompts:**
   - If automatic detection fails (e.g., Netflix UI change or localized title), the Side Panel displays a compact Season/Episode picker so the user can select the episode manually.
   - If English subtitles are disabled or unavailable in Netflix, the Side Panel displays a clear prompt (`Enable English subtitles in Netflix`).

### UF-2: Transcript Cleaning (`livesinabox.com` HTML Parser)
When parsing an episode HTML page from `livesinabox.com`:
- Extract spoken dialogue turns (`Speaker: dialogue text`).
- Strip scene headers and stage directions (`[Scene: ...]`, `(mortified)`, `(laughs)`, etc.).
- Strip HTML formatting, credits, opening/closing notes, and non-dialogue markers (`Opening Credits`, `Commercial Break`, `End`).
- Normalize whitespace and HTML entities (`&nbsp;`, `&amp;`, smart quotes).
- Split long multi-sentence turns into **sentence-level lines** while keeping the `speaker` field attached to each line, so each practice fragment maps cleanly to a spoken sentence.

### UF-3: Native Subtitle Hiding & Full-Sentence Grouping
To prevent mid-sentence ("mocho") pauses:
1. **Hide native captions:** Inject CSS to visually hide Netflix's subtitle container (`.player-timedtext` and fallbacks) while keeping captions enabled so timing cues remain available.
2. **Capture subtitle cues (TTML-first with DOM fallback):**
   - **Primary:** Intercept Netflix's English timed-text payload (TTML/DFXP) via a lightweight `MAIN`-world page bridge (`src/adapters/netflix/page-bridge.ts`) so full-episode cues (`startTime`, `endTime`, cleaned text with SDH brackets like `[laughs]` / `(sighs)` stripped) are available upfront for exact end-of-fragment pausing, lookahead grouping, and navigation.
   - **Fallback:** If timed-text interception is unavailable, fall back to observing `.player-timedtext` in the DOM via `MutationObserver`.
3. **Smart Sentence Grouping:** Group consecutive Netflix cues into a single **Practice Fragment** until a real sentence boundary is reached:
   - Ends with sentence-closing punctuation (`.`, `?`, `!`, or `."` / `?"` / `!"`), **unless** it's a common abbreviation (`Mr.`, `Mrs.`, `Dr.`, `Ms.`, `St.`, `...`).
   - Or there is a speaker change / long silence gap (e.g., `> 1.2s` between cues).
   - Safety cap: avoid merging overly long run-on blocks (e.g., max 3–4 cues or ~12 seconds) so fragments stay manageable for dictation.
4. **End-of-fragment padding:** Apply a configurable end buffer (default `+200 ms`, adjustable `0–600 ms`) before pausing so the final word/syllable is never clipped.

### UF-4: Cue-to-Transcript Alignment
- Match each grouped Netflix fragment against a local window of `livesinabox.com` lines using normalized text similarity (fuzzy token overlap / Jaccard + Levenshtein fallback) advancing monotonically forward.
- Store the matched `livesinabox.com` line range (`startLineIndex..endLineIndex`, typically a single line, or 2+ contiguous lines when one Netflix fragment spans rapid back-and-forth sentences).
- **Double episodes (`part: 2`):** When a Netflix episode maps to the second half of a combined `livesinabox.com` transcript, start the initial alignment search window near the midpoint of the transcript.
- **Low-confidence fallback (DVD vs. Netflix cuts):** If no candidate in the local window meets the similarity threshold (e.g., a cut scene or improvised line), display the cleaned Netflix fragment text with a subtle `Netflix fallback` indicator without corrupting the script pointer.
- **Manual Re-anchoring:** If alignment drifts, the user can nudge the script pointer `-1` or `+1` line (`Shift + ↑` / `Shift + ↓` or Side Panel buttons), shifting the anchor from `startLineIndex`; subsequent fragments continue matching from the new anchor.

### UF-5: Extension Modes & Fragment Practice Workflow (Dictation, Shadowing & Watch)
- **3-Way Mode selector (`Practice` | `Watch` | `Off`):**
  - **Practice:** Hides native Netflix captions, enables fragment auto-pause and keyboard shortcuts, applies configured practice speed, and supports dictation (hidden text until revealed) or shadowing.
  - **Watch:** Hides native Netflix captions and displays clean `livesinabox.com` subtitles directly on the video (at the original bottom-center position, including fullscreen) with **no** auto-pause, `1.0x` playback speed, and only `Shift + ↑` / `Shift + ↓` alignment nudging active.
  - **Off:** Restores native Netflix captions, hides the custom overlay, does not intercept keyboard shortcuts, and resets `video.playbackRate` to `1.0x`.
- **On-Video Subtitle Overlay (`showOverlay`, default ON):** Renders the clean `livesinabox.com` fragment in an isolated Shadow DOM overlay at the bottom-center of the Netflix player (continuously during active cues in `Watch` mode, and when revealed / when `Hide text` is OFF in `Practice` mode).
- **Reliable seeking:** Seeking (`Repeat`, `Previous`, `Next`) uses Netflix's internal player `seek(ms)` API via the `MAIN`-world bridge, falling back to `<video>.currentTime`.
- **Text Visibility:**
  - **Hidden (Dictation — default):** Fragment text is hidden while playing and when paused; user clicks **Reveal** or presses `V` to inspect the `livesinabox.com` text.
  - **Always Visible (Shadowing / Reading):** Fragment text is displayed immediately for each fragment.
- **Auto-Pause:** When enabled (default ON), playback pauses automatically at `fragment.endTime + endBufferMs`.
- **Navigation while paused or playing:**
  - **Repeat (`R`):** Seeks to `fragment.startTime` (minus a tiny lead-in, e.g., `100 ms`) and plays the current fragment again.
  - **Next / Continue (`N` or `Enter`):** When paused, resumes playback into the next fragment (hiding text again if in Hidden mode). When pressed while playing and the full track is loaded, jumps directly to the next fragment's `startTime`.
  - **Previous (`B`):** Jumps to the previous fragment (`currentIndex - 1` when the full track is loaded, even after manual scrubbing; or the visited-fragment history stack in DOM-fallback mode) and plays it. On the first fragment, replays fragment 0.
- **Playback Speed:** Quick selector (`0.75x`, `0.85x`, `0.9x`, `1.0x`) controlling `video.playbackRate`.
- **Speaker Names:** Toggleable ON/OFF (default OFF for cleaner dictation).

---

## 3. Keyboard Shortcuts

Active in **Practice** mode (in **Watch** mode only `Shift + ArrowUp` / `Shift + ArrowDown` are intercepted; in **Off** mode none are intercepted) when focus is not inside an editable input field. Shortcuts work with focus in **either** the Netflix tab or the Chrome Side Panel (the Side Panel forwards shortcut events to the active Netflix tab):

| Key | Action |
| :--- | :--- |
| `R` | Repeat current fragment |
| `N` or `Enter` | Next fragment / Continue playback |
| `B` | Previous fragment |
| `V` | Reveal / Hide current fragment text |
| `Shift + ArrowUp` | Shift script alignment `-1` line |
| `Shift + ArrowDown` | Shift script alignment `+1` line |

*(Shortcuts call `event.preventDefault()` and `event.stopPropagation()` so they don't trigger unintended Netflix player actions.)*

---

## 4. Chrome Side Panel UI

Opened by clicking the extension toolbar icon (`openPanelOnActionClick: true`).

### Layout (top to bottom)
1. **Header:**
   - App title (`CrazyForSubs`) + 3-way **Mode** selector (`Practice` | `Watch` | `Off`).
   - Detected episode badge (e.g., `S01E01 · The One Where Monica Gets a Roommate`) + sync status (`Ready`, `Loading...`, `Enable English subtitles in Netflix`, `Open Friends on Netflix`).
   - Collapsible manual episode selector (Season 1–10 / Episode) as fallback.
2. **Fragment Card (main area):**
   - When **Hidden**: clean placeholder (`Hidden for dictation — press V to reveal`) + prominent **Reveal (`V`)** button.
   - When **Revealed / Visible**: large, readable `livesinabox.com` text for the current fragment (with optional speaker label, or cleaned Netflix text with a subtle `Netflix fallback` badge when alignment confidence is below threshold).
   - Subtle alignment indicator (`Line 42 / 318`) with `-1` / `+1` nudge buttons.
3. **Playback Controls:**
   - `Prev (B)` · `Repeat (R)` · `Next (N)`
   - Toggle: **On-video subtitles** (ON/OFF)
   - Toggle: **Show speaker** (ON/OFF)
   - Toggle: **Auto-pause** (ON/OFF, Practice mode)
   - Toggle: **Hide text** (ON/OFF, Practice mode)
   - **Speed:** `0.75x` | `0.85x` | `0.9x` | `1.0x`
   - **End buffer:** slider `0 ms – 600 ms` (default `200 ms`)
4. **Footer:**
   - Compact collapsible keyboard shortcuts reference.

---

## 5. Architecture Overview (Hexagonal / Ports & Adapters)

CrazyForSubs isolates pure dictation/transcript logic from Chrome and Netflix APIs:

- **Domain (`src/domain/`):** Pure TypeScript models (`EpisodeRef`, `TranscriptLine`, `SubtitleCue`, `PracticeFragment`, `Settings`) and deterministic algorithms (`transcriptParser`, `sentenceGrouper`, `fragmentAligner`, `episodeCatalog`). Zero browser or Chrome dependencies.
- **Application (`src/application/`):**
  - **Ports (`ports.ts`):** `TranscriptRepository`, `StoragePort`, `PlayerPort`, `SubtitleSourcePort`.
  - **Use Cases:** `LoadEpisodeUseCase` (cache-first transcript loading) and `PracticeController` (fragment state machine: auto-pause, repeat, next, prev, reveal/hide, alignment nudge).
- **Adapters (`src/adapters/`):**
  - `livesinabox/`: fetches raw episode HTML from `livesinabox.com`.
  - `chrome/`: `chrome.storage.local` persistence and typed Chrome runtime/tab messaging.
  - `netflix/`: `MAIN`-world `page-bridge.ts` (timed-text TTML interception, reliable `seek(ms)`, player metadata), `<video>` fallback (`PlayerPort`), native subtitle hiding + DOM cue fallback (`SubtitleSourcePort`), and SPA episode detector.
- **Entrypoints (`src/entrypoints/`):** `background/service-worker.ts`, `content/content.ts`, and `sidepanel/` UI.

---

## 6. Persistence (`chrome.storage.local`)

- `settings`: `{ mode, practiceEnabled, hideText, autoPause, showSpeaker, showOverlay, playbackRate, endBufferMs }`
- `transcriptCache:<episodeId>`: `{ episodeId, title, lines, fetchedAt, lastAccessedAt }` (cached parsed lines per episode to avoid repeated network requests to `livesinabox.com`, capped at the **30 most recently accessed episodes** via LRU eviction to stay well within Chrome's 10 MB `chrome.storage.local` quota).

---

## 7. Acceptance Criteria (v1)

- [ ] Opening any *Friends* episode on Netflix automatically detects Season/Episode and loads the matching `livesinabox.com` transcript without manual steps.
- [ ] Native Netflix captions are visually hidden while Practice Mode is active.
- [ ] Multi-cue sentences on Netflix are grouped into complete sentences before auto-pausing (no mid-sentence cuts), with configurable end-buffer padding.
- [ ] Dictation flow works hands-free with `R` (repeat), `V` (reveal), `N`/`Enter` (next), and `B` (previous).
- [ ] Manual `-1` / `+1` alignment nudge immediately updates the displayed `livesinabox.com` line and anchors subsequent matches.
- [ ] Domain (`transcriptParser`, `sentenceGrouper`, `fragmentAligner`, `episodeCatalog`) and application (`LoadEpisodeUseCase`, `PracticeController`) are covered by Vitest unit tests (`npm test`), and `npm run build` produces a clean, loadable `dist/` Chrome extension.
