# CrazyForSubs

**Zero-friction Chrome Extension (Manifest V3) for practicing English dictation and shadowing with *Friends* on Netflix.**

## Why CrazyForSubs?

Practicing English dictation or shadowing on Netflix comes with two common frustrations:
1. **Inaccurate captions:** Netflix's English captions are often SDH (with sound descriptions like `[laughs]`) or abridged instead of matching the exact spoken dialogue.
2. **Awkward mid-sentence pauses:** Existing language-learning extensions pause at Netflix's raw subtitle cue boundaries, which are split for screen space rather than grammar—cutting sentences in half.

**CrazyForSubs** fixes both automatically: open any *Friends* episode on Netflix, and the extension detects the episode, loads the clean spoken transcript from [Crazy For Friends (`livesinabox.com`)](https://www.livesinabox.com/friends/scripts.shtml), hides Netflix's native captions, and pauses cleanly at **complete sentence boundaries**.

## Key Features (v1)

- **Zero-friction auto-detection:** Automatically detects Season & Episode on Netflix and loads the matching *Friends* transcript (all 10 seasons / 236 episodes indexed and cached locally).
- **Spoiler-free dictation mode:** Hides native Netflix captions and keeps transcript text hidden by default until you press `V` to reveal and verify what you wrote.
- **Complete-sentence pausing:** Groups multi-cue Netflix captions into full sentences with a configurable end-of-sentence buffer (`+200 ms` default) so the final syllable is never clipped.
- **Hands-free keyboard controls:** Repeat (`R`), Reveal/Hide (`V`), Next (`N`/`Enter`), Previous (`B`), and manual alignment nudge (`Shift + ↑ / ↓`).
- **Chrome Side Panel UI:** Clean side panel for playback speed (`0.75x`–`1.0x`), auto-pause toggle, speaker label toggle, and alignment controls.

## Tech Stack & Architecture

- **Stack:** TypeScript, Vite, Vitest, Chrome Manifest V3
- **Architecture:** Lightweight Hexagonal Architecture (Ports & Adapters) isolating pure transcript parsing, sentence grouping, and alignment from Chrome and Netflix DOM APIs.

## Documentation

- [SPEC.md](./SPEC.md) — Functional and technical specification (v1).
- [AGENTS.md](./AGENTS.md) — Architecture rules, MV3 constraints, and contributor/agent guidelines.
