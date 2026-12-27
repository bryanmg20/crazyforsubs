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
1. User navigates to a *Friends* episode on `netflix.com/watch/*`.
2. The content script detects that the active title is *Friends* and extracts the Season and Episode number (e.g., `S1:E1`, `T1:E1`, or episode title from Netflix's player DOM).
3. The service worker looks up the episode in the bundled 236-episode index (`src/lib/episodes.json`).
4. If cached in `chrome.storage.local`, it returns the parsed dialogue lines immediately; otherwise it fetches the episode HTML from `livesinabox.com`, parses and cleans it, caches it, and sends it to the content script and Side Panel.
5. **Fallback:** If automatic detection fails (e.g., Netflix UI change or localized title), the Side Panel displays a compact Season/Episode picker so the user can select the episode manually.

### UF-2: Transcript Cleaning (`livesinabox.com` HTML Parser)
When parsing an episode HTML page from `livesinabox.com`:
- Extract spoken dialogue turns (`Speaker: dialogue text`).
- Strip scene headers and stage directions (`[Scene: ...]`, `(mortified)`, `(laughs)`, etc.).
- Strip HTML formatting, credits, opening/closing notes, and non-dialogue markers (`Opening Credits`, `Commercial Break`, `End`).
- Normalize whitespace and HTML entities (`&nbsp;`, `&amp;`, smart quotes).
- Split long multi-sentence turns into **sentence-level lines** while keeping the `speaker` field attached to each line, so each practice fragment maps cleanly to a spoken sentence.

### UF-3: Native Subtitle Hiding & Full-Sentence Grouping
To prevent mid-sentence ("mocho") pauses:
1. **Hide native captions:** Inject CSS to visually hide Netflix's subtitle container (`.player-timedtext` and fallbacks) while keeping it active in the DOM/data stream so timing cues remain available.
2. **Capture background cues:** Observe/extract Netflix's English subtitle cues (start time, end time, raw text) with SDH brackets stripped (`[laughs]`, `(sighs)`).
3. **Smart Sentence Grouping:** Group consecutive Netflix cues into a single **Practice Fragment** until a real sentence boundary is reached:
   - Ends with sentence-closing punctuation (`.`, `?`, `!`, or `."` / `?"` / `!"`), **unless** it's a common abbreviation (`Mr.`, `Mrs.`, `Dr.`, `Ms.`, `St.`, `...`).
   - Or there is a speaker change / long silence gap (e.g., `> 1.2s` between cues).
   - Safety cap: avoid merging overly long run-on blocks (e.g., max 3–4 cues or ~12 seconds) so fragments stay manageable for dictation.
4. **End-of-fragment padding:** Apply a configurable end buffer (default `+200 ms`, adjustable `0–600 ms`) before pausing so the final word/syllable is never clipped.

### UF-4: Cue-to-Transcript Alignment
- Match each grouped Netflix fragment against a local window of `livesinabox.com` lines using normalized text similarity (fuzzy token overlap / Jaccard + Levenshtein fallback) advancing monotonically forward.
- Store the matched `livesinabox` line index for each fragment.
- **Manual Re-anchoring:** If a televised/Netflix cut differs from the `livesinabox.com` script (e.g., a cut scene or improvised line), the user can nudge the script pointer `-1` or `+1` line (`Shift + ↑` / `Shift + ↓` or Side Panel buttons); subsequent fragments continue matching from the new anchor.

### UF-5: Fragment Practice Workflow (Dictation & Shadowing)
- **Practice Mode toggle:** ON/OFF in the Side Panel (when OFF, Netflix behaves normally and keyboard shortcuts are not intercepted).
- **Text Visibility:**
  - **Hidden (Dictation — default):** Fragment text is hidden while playing and when paused; user clicks **Reveal** or presses `V` to inspect the `livesinabox.com` text.
  - **Always Visible (Shadowing / Reading):** Fragment text is displayed immediately for each fragment.
- **Auto-Pause:** When enabled (default ON), playback pauses automatically at `fragment.endTime + endBufferMs`.
- **Navigation while paused or playing:**
  - **Repeat (`R`):** Seeks to `fragment.startTime` (minus a tiny lead-in, e.g., `100 ms`) and plays the current fragment again.
  - **Next / Continue (`N` or `Enter`):** Resumes playback into the next fragment (and hides text again if in Hidden mode).
  - **Previous (`B`):** Jumps to the previous fragment's `startTime` and plays it.
- **Playback Speed:** Quick selector (`0.75x`, `0.85x`, `0.9x`, `1.0x`) controlling `video.playbackRate`.
- **Speaker Names:** Toggleable ON/OFF (default OFF for cleaner dictation).

---

## 3. Keyboard Shortcuts

Active **only** when Practice Mode is ON and focus is not inside an editable input field:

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
   - App title (`CrazyForSubs`) + Master **Practice Mode** toggle (ON/OFF).
   - Detected episode badge (e.g., `S01E01 · The One Where Monica Gets a Roommate`) + sync status (`Ready`, `Loading...`, `Open Friends on Netflix`).
   - Collapsible manual episode selector (Season 1–10 / Episode) as fallback.
2. **Fragment Card (main area):**
   - When **Hidden**: clean placeholder (`Hidden for dictation — press V to reveal`) + prominent **Reveal (`V`)** button.
   - When **Revealed / Visible**: large, readable `livesinabox.com` text for the current fragment (with optional speaker label).
   - Subtle alignment indicator (`Line 42 / 318`) with `-1` / `+1` nudge buttons.
3. **Playback Controls:**
   - `Prev (B)` · `Repeat (R)` · `Next (N)`
   - Toggle: **Auto-pause** (ON/OFF)
   - Toggle: **Hide text** (ON/OFF)
   - Toggle: **Show speaker** (ON/OFF)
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
  - `netflix/`: `<video>` control (`PlayerPort`), native subtitle hiding + DOM cue observation (`SubtitleSourcePort`), and episode title/number detection.
- **Entrypoints (`src/entrypoints/`):** `background/service-worker.ts`, `content/content.ts`, and `sidepanel/` UI.

---

## 6. Persistence (`chrome.storage.local`)

- `settings`: `{ practiceEnabled, hideText, autoPause, showSpeaker, playbackRate, endBufferMs }`
- `transcriptCache:<episodeId>`: `{ episodeId, title, lines, fetchedAt }` (cached parsed lines per episode to avoid repeated network requests to `livesinabox.com`).

---

## 7. Acceptance Criteria (v1)

- [ ] Opening any *Friends* episode on Netflix automatically detects Season/Episode and loads the matching `livesinabox.com` transcript without manual steps.
- [ ] Native Netflix captions are visually hidden while Practice Mode is active.
- [ ] Multi-cue sentences on Netflix are grouped into complete sentences before auto-pausing (no mid-sentence cuts), with configurable end-buffer padding.
- [ ] Dictation flow works hands-free with `R` (repeat), `V` (reveal), `N`/`Enter` (next), and `B` (previous).
- [ ] Manual `-1` / `+1` alignment nudge immediately updates the displayed `livesinabox.com` line and anchors subsequent matches.
- [ ] Domain (`transcriptParser`, `sentenceGrouper`, `fragmentAligner`, `episodeCatalog`) and application (`LoadEpisodeUseCase`, `PracticeController`) are covered by Vitest unit tests (`npm test`), and `npm run build` produces a clean, loadable `dist/` Chrome extension.
