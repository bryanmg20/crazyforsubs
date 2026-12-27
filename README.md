<div align="center">
  <img src="./icons/icon-128.png" alt="CrazyForSubs icon" width="96" height="96" />
  <h1>CrazyForSubs</h1>
  <p><strong>Zero-friction Chrome Extension (Manifest V3) for practicing English dictation and shadowing with <em>Friends</em> on Netflix.</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Status-In_Development-F59E0B?style=for-the-badge" alt="Status: In Development" />
    <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Chrome_MV3-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome MV3" />
    <img src="https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite" />
    <img src="https://img.shields.io/badge/Vitest-6E9F18?style=for-the-badge&logo=vitest&logoColor=white" alt="Vitest" />
    <img src="https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white" alt="HTML5" />
    <img src="https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css3&logoColor=white" alt="CSS3" />
  </p>
</div>

> [!WARNING]
> **Active Development:** CrazyForSubs is currently in active development (pre-release). Features, alignment behavior, and UI may change frequently, and edge cases on Netflix are still being refined.

## Why CrazyForSubs?

Practicing English dictation or shadowing on Netflix comes with two common frustrations:
1. **Inaccurate captions:** Netflix's English captions are often SDH (with sound descriptions like `[laughs]`) or abridged instead of matching the exact spoken dialogue.
2. **Awkward mid-sentence pauses:** Existing language-learning extensions pause at Netflix's raw subtitle cue boundaries, which are split for screen space rather than grammar—cutting sentences in half.

**CrazyForSubs** fixes both automatically: open any *Friends* episode on Netflix, and the extension detects the episode, loads the clean spoken transcript from [Crazy For Friends (`livesinabox.com`)](https://www.livesinabox.com/friends/scripts.shtml), hides Netflix's native captions, and pauses cleanly at **complete sentence boundaries**.

## Key Features (v1)

- **Zero-friction auto-detection:** Automatically detects Season & Episode on Netflix and loads the matching *Friends* transcript (all 10 seasons / 236 episodes indexed and cached locally).
- **Three viewing modes (`Practice` | `Watch` | `Off`):** Switch between spoiler-free dictation practice, watching with clean transcript subtitles replacing Netflix's captions via an on-video overlay, or turning the extension off.
- **Spoiler-free dictation mode:** Hides native Netflix captions and keeps transcript text hidden by default until you press `V` to reveal and verify what you wrote.
- **Complete-sentence pausing:** Groups multi-cue Netflix captions into full sentences with a configurable end-of-sentence buffer (`+200 ms` default) so the final syllable is never clipped.
- **Hands-free keyboard controls:** Repeat (`R`), Reveal/Hide (`V`), Next (`N`/`Enter`), Previous (`B`), and manual alignment nudge (`Shift + ↑ / ↓`).
- **Chrome Side Panel UI:** Clean side panel for playback speed (`0.75x`–`1.0x`), auto-pause toggle, speaker label toggle, and alignment controls.

## Getting Started

```bash
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `dist/` folder.
3. Open any *Friends* episode on Netflix and click the **CrazyForSubs** toolbar icon to open the Side Panel.

## Tech Stack & Architecture

- **Stack:** TypeScript, Vite, Vitest, Chrome Manifest V3
- **Architecture:** Lightweight Hexagonal Architecture (Ports & Adapters) isolating pure transcript parsing, sentence grouping, and alignment from Chrome and Netflix DOM APIs.

## Documentation

- [SPEC.md](./SPEC.md) — Functional and technical specification (v1).
- [AGENTS.md](./AGENTS.md) — Architecture rules, MV3 constraints, and contributor/agent guidelines.
