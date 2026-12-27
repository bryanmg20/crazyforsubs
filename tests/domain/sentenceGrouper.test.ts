import { describe, expect, it } from 'vitest';
import {
  cleanNetflixCueText,
  endsSentence,
  groupCuesIntoFragments,
  joinCueTextsDeduplicated,
} from '../../src/domain/sentenceGrouper';
import type { SubtitleCue } from '../../src/domain/models';

describe('cleanNetflixCueText', () => {
  it('strips SDH brackets, parentheticals, music notes, and collapses whitespace', () => {
    expect(cleanNetflixCueText('[laughs]\n♪ Hello there (sighs) ♪')).toBe('Hello there');
    expect(cleanNetflixCueText('[door slams] [audience cheering]')).toBe('');
  });
});

describe('endsSentence', () => {
  it('detects true sentence endings and ignores abbreviations and ellipses', () => {
    expect(endsSentence('Are you kidding me?')).toBe(true);
    expect(endsSentence('She said, "Leave."')).toBe(true);
    expect(endsSentence('We did it!')).toBe(true);
    expect(endsSentence('Wait for Dr.')).toBe(false);
    expect(endsSentence('Hello Mr.')).toBe(false);
    expect(endsSentence('Well, I thought...')).toBe(false);
    expect(endsSentence("We went to St. Luke's.")).toBe(true);
    expect(endsSentence('And then she went to')).toBe(false);
  });
});

describe('groupCuesIntoFragments', () => {
  it('merges multi-cue sentences until real sentence punctuation', () => {
    const cues: SubtitleCue[] = [
      { startTime: 1000, endTime: 2200, text: "I don't know if I should" },
      { startTime: 2300, endTime: 3600, text: 'tell him about Mr.' },
      { startTime: 3700, endTime: 4900, text: 'Bing right now.' },
      { startTime: 5100, endTime: 6100, text: '[laughs]' },
      { startTime: 6200, endTime: 7400, text: 'Maybe tomorrow.' },
    ];

    const fragments = groupCuesIntoFragments(cues);
    expect(fragments).toHaveLength(2);
    expect(fragments[0]).toMatchObject({
      id: 'frag-0',
      startTime: 1000,
      endTime: 4900,
      netflixText: "I don't know if I should tell him about Mr. Bing right now.",
    });
    expect(fragments[1]).toMatchObject({
      id: 'frag-1',
      startTime: 6200,
      endTime: 7400,
      netflixText: 'Maybe tomorrow.',
    });
  });

  it('splits on silence gaps greater than 1.2s', () => {
    const cues: SubtitleCue[] = [
      { startTime: 1000, endTime: 2000, text: 'First half' },
      { startTime: 3500, endTime: 4500, text: 'after a long pause.' },
    ];

    const fragments = groupCuesIntoFragments(cues);
    expect(fragments).toHaveLength(2);
    expect(fragments[0]?.netflixText).toBe('First half');
    expect(fragments[1]?.netflixText).toBe('after a long pause.');
  });

  it('splits on speaker-change dashes', () => {
    const cues: SubtitleCue[] = [
      { startTime: 1000, endTime: 2000, text: '- Hey, what are you doing' },
      { startTime: 2100, endTime: 3000, text: '- Just grabbing coffee.' },
    ];

    const fragments = groupCuesIntoFragments(cues);
    expect(fragments).toHaveLength(2);
    expect(fragments[0]?.netflixText).toBe('- Hey, what are you doing');
    expect(fragments[1]?.netflixText).toBe('- Just grabbing coffee.');
  });

  it('enforces max 4 cues per fragment safety cap', () => {
    const cues: SubtitleCue[] = [
      { startTime: 0, endTime: 1000, text: 'One' },
      { startTime: 1100, endTime: 2000, text: 'two' },
      { startTime: 2100, endTime: 3000, text: 'three' },
      { startTime: 3100, endTime: 4000, text: 'four' },
      { startTime: 4100, endTime: 5000, text: 'five.' },
    ];

    const fragments = groupCuesIntoFragments(cues);
    expect(fragments).toHaveLength(2);
    expect(fragments[0]?.netflixText).toBe('One two three four');
    expect(fragments[1]?.netflixText).toBe('five.');
  });

  it('enforces ~12 second duration safety cap', () => {
    const cues: SubtitleCue[] = [
      { startTime: 0, endTime: 6000, text: 'First very long clause' },
      { startTime: 6200, endTime: 13000, text: 'and a second long clause.' },
    ];

    const fragments = groupCuesIntoFragments(cues);
    expect(fragments).toHaveLength(2);
    expect(fragments[0]?.netflixText).toBe('First very long clause');
    expect(fragments[1]?.netflixText).toBe('and a second long clause.');
  });

  it('keeps genuinely overlapping dual-speaker cues as separate fragments', () => {
    const cues: SubtitleCue[] = [
      { startTime: 1000, endTime: 4000, text: 'My eye is a 100% better.' },
      { startTime: 1500, endTime: 2500, text: 'Really?' },
    ];

    const fragments = groupCuesIntoFragments(cues);
    expect(fragments).toHaveLength(2);
    expect(fragments[0]).toMatchObject({
      startTime: 1000,
      endTime: 4000,
      netflixText: 'My eye is a 100% better.',
    });
    expect(fragments[1]).toMatchObject({
      startTime: 1500,
      endTime: 2500,
      netflixText: 'Really?',
    });
  });

  it('merges overlapping single-speaker roll-up CC cues without duplicating words', () => {
    expect(
      joinCueTextsDeduplicated(
        'For every dollar',
        'For every dollar Shutter Speed makes, one penny of it goes right',
      ),
    ).toBe('For every dollar Shutter Speed makes, one penny of it goes right');
    expect(
      joinCueTextsDeduplicated(
        'one penny of it goes right',
        "right in Joey's pocket.",
      ),
    ).toBe("one penny of it goes right in Joey's pocket.");

    const rollUpCues: SubtitleCue[] = [
      { startTime: 10000, endTime: 12000, text: 'For every dollar' },
      {
        startTime: 10500,
        endTime: 13000,
        text: 'For every dollar Shutter Speed makes, one penny of it goes right',
      },
      {
        startTime: 12200,
        endTime: 14200,
        text: "right in Joey's pocket.",
      },
    ];

    const fragments = groupCuesIntoFragments(rollUpCues);
    expect(fragments).toHaveLength(1);
    expect(fragments[0]).toMatchObject({
      startTime: 10000,
      endTime: 14200,
      netflixText: "For every dollar Shutter Speed makes, one penny of it goes right in Joey's pocket.",
    });
  });
});
