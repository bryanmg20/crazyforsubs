import { describe, expect, it } from 'vitest';
import {
  alignFragments,
  alignSingleFragment,
  computeSimilarity,
  nudgeAnchor,
} from '../../src/domain/fragmentAligner';
import type { PracticeFragment, TranscriptLine } from '../../src/domain/models';

function makeLines(texts: string[]): TranscriptLine[] {
  return texts.map((text, index) => ({ index, speaker: 'Speaker', text }));
}

function makeFragments(texts: string[]): PracticeFragment[] {
  return texts.map((netflixText, i) => ({
    id: `frag-${i}`,
    startTime: i * 2000,
    endTime: i * 2000 + 1800,
    netflixText,
    startLineIndex: null,
    endLineIndex: null,
    isFallback: false,
  }));
}

describe('fragmentAligner', () => {
  it('aligns exact and abridged Netflix fragments monotonically', () => {
    const lines = makeLines([
      "There's nothing to tell!",
      "He's just some guy I work with!",
      'Come on, you are going out with the guy!',
      "There's gotta be something wrong with him!",
    ]);
    const fragments = makeFragments([
      "There's nothing to tell!",
      'Just some guy I work with.',
      "Gotta be something wrong with him!",
    ]);

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 0, isFallback: false });
    expect(aligned[1]).toMatchObject({ startLineIndex: 1, endLineIndex: 1, isFallback: false });
    expect(aligned[2]).toMatchObject({ startLineIndex: 3, endLineIndex: 3, isFallback: false });
  });

  it('marks cut or unmatched lines as Netflix fallback without corrupting pointer', () => {
    const lines = makeLines([
      'All right Joey, be nice.',
      'So does he have a hump?',
      'Wait, does he eat chalk?',
    ]);
    const fragments = makeFragments([
      'All right Joey, be nice.',
      'Completely unrelated improvised subtitle line about pineapples.',
      'So does he have a hump?',
    ]);

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 0, isFallback: false });
    expect(aligned[1]).toMatchObject({
      startLineIndex: null,
      endLineIndex: null,
      isFallback: true,
    });
    expect(aligned[2]).toMatchObject({ startLineIndex: 1, endLineIndex: 1, isFallback: false });
  });

  it('maps a fragment spanning rapid back-and-forth lines to a contiguous range', () => {
    const lines = makeLines([
      'Hey!',
      'How are you?',
      'Pretty good, thanks.',
      'Let us grab coffee.',
    ]);
    const fragments = makeFragments([
      'Hey! How are you?',
      'Let us grab coffee.',
    ]);

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 1, isFallback: false });
    expect(aligned[1]).toMatchObject({ startLineIndex: 3, endLineIndex: 3, isFallback: false });
  });

  it('starts part: 2 alignment near the midpoint of combined transcripts', () => {
    const filler = Array.from({ length: 20 }, (_, i) => `Filler line number ${i} from episode.`);
    const lines = makeLines([
      'Hello there!',
      ...filler,
      'Hello there!',
      'Welcome to part two of the wedding.',
    ]);
    const fragments = makeFragments([
      'Hello there!',
      'Welcome to part two of the wedding.',
    ]);

    const aligned = alignFragments(fragments, lines, { part: 2 });
    expect(aligned[0]?.startLineIndex).toBe(21);
    expect(aligned[1]?.startLineIndex).toBe(22);
  });

  it('supports manual -1 and +1 anchor nudging and re-aligns subsequent fragments', () => {
    const lines = makeLines([
      'First line.',
      'Second line here.',
      'Third line here.',
      'Fourth line here.',
      'Fifth final line.',
    ]);
    const fragments = alignFragments(
      makeFragments(['Second line here.', 'Fourth line here.']),
      lines,
    );

    const nudgedDown = nudgeAnchor(fragments, lines, 0, 1);
    expect(nudgedDown[0]).toMatchObject({ startLineIndex: 2, endLineIndex: 2, isFallback: false });
    expect(nudgedDown[1]).toMatchObject({ startLineIndex: 3, endLineIndex: 3, isFallback: false });

    const nudgedUp = nudgeAnchor(nudgedDown, lines, 0, -1);
    expect(nudgedUp[0]).toMatchObject({ startLineIndex: 1, endLineIndex: 1, isFallback: false });

    expect(computeSimilarity("How you doin'?", 'How you doin?')).toBe(1);
  });

  it('normalizes colloquial spoken forms and percentage symbols across episodes', () => {
    const lines = makeLines([
      "Y'know, I gotta tell ya, those eye drops are a miracle.",
      'My eye is a 100% better.',
    ]);
    const fragments = makeFragments([
      'You know, I got to tell you, those eye drops are a miracle.',
      'My eye is a 100 percent better.',
    ]);

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 0, isFallback: false });
    expect(aligned[1]).toMatchObject({ startLineIndex: 1, endLineIndex: 1, isFallback: false });
  });

  it('recovers alignment automatically after a long (>25 line) cut scene', () => {
    const cutScene = Array.from(
      { length: 40 },
      (_, i) => `Unaired DVD extra dialogue line number ${i} about sandwiches.`,
    );
    const lines = makeLines([
      'Hey, welcome back to Central Perk!',
      ...cutScene,
      'Those eye drops are a miracle!',
      'They are still in my coat.',
    ]);
    const fragments = makeFragments([
      'Hey, welcome back to Central Perk!',
      'Those eye drops are a miracle!',
      'Those eye drops are a miracle!',
      'Those eye drops are a miracle!',
      'They are still in my coat.',
    ]);

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 0, isFallback: false });
    // First 3 attempts fail inside the narrow 25-line window -> recovery widens to +120 lines
    expect(aligned[4]).toMatchObject({ startLineIndex: 42, endLineIndex: 42, isFallback: false });
  });

  it('does not reject exact distant matches due to distancePenalty', () => {
    const filler = Array.from(
      { length: 260 },
      (_, i) => `Filler line number ${i} from earlier scenes.`,
    );
    const lines = makeLines([...filler, 'Could I be wearing any more clothes?']);
    const [fragment] = makeFragments(['Could I be wearing any more clothes?']);

    const result = alignSingleFragment(
      fragment,
      lines,
      0,
      { similarityThreshold: 0.58, ignoreDistancePenalty: true },
      { start: 0, end: lines.length - 1 },
    );

    expect(result.fragment).toMatchObject({
      startLineIndex: 260,
      endLineIndex: 260,
      isFallback: false,
    });
    expect(result.score).toBe(1);
  });

  it('globally locks onto mid-episode segmented subtitles and back-fills short opening lines', () => {
    const before = Array.from({ length: 150 }, (_, i) => `Earlier scene line ${i}.`);
    const after = Array.from({ length: 145 }, (_, i) => `Later scene line ${i}.`);
    const lines = makeLines([
      ...before,
      'Hey!',
      'My eye is a 100% better.',
      "They're still in my coat.",
      ...after,
    ]);

    const fragments: PracticeFragment[] = [
      {
        id: 'f-0',
        startTime: 433_000,
        endTime: 433_600,
        netflixText: 'Hey!',
        startLineIndex: null,
        endLineIndex: null,
        isFallback: false,
      },
      {
        id: 'f-1',
        startTime: 434_000,
        endTime: 436_000,
        netflixText: 'My eye is a 100 percent better.',
        startLineIndex: null,
        endLineIndex: null,
        isFallback: false,
      },
      {
        id: 'f-2',
        startTime: 436_200,
        endTime: 437_800,
        netflixText: "They're still in my coat.",
        startLineIndex: null,
        endLineIndex: null,
        isFallback: false,
      },
    ];

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 150, endLineIndex: 150, isFallback: false });
    expect(aligned[1]).toMatchObject({ startLineIndex: 151, endLineIndex: 151, isFallback: false });
    expect(aligned[2]).toMatchObject({ startLineIndex: 152, endLineIndex: 152, isFallback: false });
  });

  it('re-locks cleanly across a >30s time jump between merged subtitle segments', () => {
    const middle = Array.from({ length: 240 }, (_, i) => `Skipped middle dialogue ${i}.`);
    const lines = makeLines([
      'First scene opening line.',
      ...middle,
      'We were on a break for real this time!',
    ]);

    const fragments: PracticeFragment[] = [
      {
        id: 'f-0',
        startTime: 2_000,
        endTime: 4_000,
        netflixText: 'First scene opening line.',
        startLineIndex: null,
        endLineIndex: null,
        isFallback: false,
      },
      {
        id: 'f-1',
        startTime: 1_080_000,
        endTime: 1_083_000,
        netflixText: 'We were on a break for real this time!',
        startLineIndex: null,
        endLineIndex: null,
        isFallback: false,
      },
    ];

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 0, isFallback: false });
    expect(aligned[1]).toMatchObject({ startLineIndex: 241, endLineIndex: 241, isFallback: false });
  });

  it('prevents ad-libbed short lines from leaping forward and prevents stop-word false matches (pb2.webm regression)', () => {
    const filler1 = Array.from({ length: 14 }, (_, i) => `Hallway filler line ${i}.`);
    const filler2 = Array.from({ length: 118 }, (_, i) => `Vegas filler line ${i}.`);
    const lines = makeLines([
      "You're young; you probably don't have glaucoma.", // 0 (216)
      'Great!!', // 1 (217)
      'It was very, very nice to meet you sir--Ow!', // 2 (218)
      'Hey!', // 3 (219)
      'What are you doing?!', // 4 (220)
      'Are you crazy!', // 5 (221)
      'Okay.', // 6 (222)
      "You've got a small, minor infection in that left eye.", // 7 (223)
      ...filler1,
      'Oh yeah!', // 22 (238 - different scene)
      ...filler2,
      'What are you talking about?!', // 141 (362 - different scene)
    ]);

    expect(computeSimilarity('What are you doing?!', 'What are you talking about?!')).toBeLessThan(0.5);

    const fragments = makeFragments([
      "You're young; you probably don't have glaucoma.",
      'Oh yeah!',
      'Okay. So it was very, nice to meet you, sir.',
      'What are you doing?! Are you crazy?!',
      "Okay. You've got a small, minor infection in that left eye.",
    ]);

    const aligned = alignFragments(fragments, lines);
    expect(aligned[0]).toMatchObject({ startLineIndex: 0, endLineIndex: 0, isFallback: false });
    // Ad-libbed "Oh yeah!" must NOT leap to line 22 in another scene
    expect(aligned[1]).toMatchObject({ isFallback: true });
    // Scene continues smoothly right where it should
    expect(aligned[2]).toMatchObject({ startLineIndex: 2, endLineIndex: 2, isFallback: false });
    expect(aligned[3]).toMatchObject({ startLineIndex: 4, endLineIndex: 5, isFallback: false });
    expect(aligned[4]).toMatchObject({ startLineIndex: 6, endLineIndex: 7, isFallback: false });
  });
});
