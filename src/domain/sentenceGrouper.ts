import type { PracticeFragment, SubtitleCue } from './models';

export const MAX_SILENCE_GAP_MS = 1200;
export const OVERLAP_SPLIT_THRESHOLD_MS = -150;
export const MAX_CUES_PER_FRAGMENT = 4;
export const MAX_FRAGMENT_DURATION_MS = 12000;

const TRAILING_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'st',
  'jr',
  'sr',
  'prof',
  'vs',
  'etc',
]);

export function cleanNetflixCueText(raw: string): string {
  if (!raw || typeof raw !== 'string') {
    return '';
  }

  return raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[♪♫]+/g, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function startsWithSpeakerDash(text: string): boolean {
  return /^[-–—]\s*\S/.test(text.trim());
}

export function endsSentence(rawText: string): boolean {
  const text = rawText.trim().replace(/["')\]}]+$/, '').trim();
  if (!text) {
    return false;
  }

  // Ellipses ("..." or "…") usually indicate a trailing thought or continuation
  if (/(?:\.{2,}|…)$/.test(text)) {
    return false;
  }

  if (text.endsWith('?') || text.endsWith('!')) {
    return true;
  }

  if (!text.endsWith('.')) {
    return false;
  }

  const lastTokenMatch = text.slice(0, -1).match(/(?:^|[\s([{"'])([A-Za-z]+)$/);
  if (lastTokenMatch) {
    const word = lastTokenMatch[1].toLowerCase();
    const tokenStart = text.length - 1 - lastTokenMatch[1].length;
    const precededByApostrophe = tokenStart > 0 && text[tokenStart - 1] === "'";
    if (!precededByApostrophe && TRAILING_ABBREVIATIONS.has(word)) {
      return false;
    }
  }

  return true;
}

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
}

export function joinCueTextsDeduplicated(existing: string, incoming: string): string {
  const a = existing.trim();
  const b = incoming.trim();
  if (!a) return b;
  if (!b) return a;

  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();

  if (lowerB.startsWith(lowerA)) {
    return b;
  }
  if (lowerA.endsWith(lowerB)) {
    return a;
  }

  const tokensA = a.split(/\s+/);
  const tokensB = b.split(/\s+/);
  const maxOverlap = Math.min(tokensA.length, tokensB.length, 10);

  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    let matches = true;
    for (let i = 0; i < overlap; i += 1) {
      const left = normalizeToken(tokensA[tokensA.length - overlap + i]);
      const right = normalizeToken(tokensB[i]);
      if (!left || left !== right) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const suffix = tokensB.slice(overlap).join(' ');
      return suffix ? `${a} ${suffix}` : a;
    }
  }

  return `${a} ${b}`.replace(/\s+/g, ' ').trim();
}

export function groupCuesIntoFragments(cues: readonly SubtitleCue[]): PracticeFragment[] {
  const fragments: PracticeFragment[] = [];
  let buffer: SubtitleCue[] = [];

  const flush = (): void => {
    if (buffer.length === 0) {
      return;
    }
    const first = buffer[0];
    const maxEnd = buffer.reduce((acc, cue) => Math.max(acc, cue.endTime), first.endTime);
    let joinedText = '';
    for (const cue of buffer) {
      joinedText = joinCueTextsDeduplicated(joinedText, cue.text);
    }
    joinedText = joinedText.replace(/\s+/g, ' ').trim();

    if (joinedText) {
      fragments.push({
        id: `frag-${fragments.length}`,
        startTime: first.startTime,
        endTime: maxEnd,
        netflixText: joinedText,
        startLineIndex: null,
        endLineIndex: null,
        isFallback: false,
      });
    }
    buffer = [];
  };

  for (const rawCue of cues) {
    const cleanedText = cleanNetflixCueText(rawCue.text);
    if (!cleanedText || !/[A-Za-z0-9]/.test(cleanedText)) {
      continue;
    }

    const cue: SubtitleCue = {
      startTime: rawCue.startTime,
      endTime: rawCue.endTime,
      text: cleanedText,
    };

    if (buffer.length > 0) {
      const prev = buffer[buffer.length - 1];
      const bufferStart = buffer[0].startTime;
      const gapMs = cue.startTime - prev.endTime;
      const nextDurationMs = Math.max(cue.endTime, prev.endTime) - bufferStart;

      // Only split overlapping cues when the previous cue ended a sentence or the new cue
      // starts with a speaker dash — otherwise treat it as single-speaker progressive CC roll-up.
      const isDistinctOverlap =
        gapMs < OVERLAP_SPLIT_THRESHOLD_MS &&
        (endsSentence(prev.text) || startsWithSpeakerDash(cue.text));

      if (
        gapMs > MAX_SILENCE_GAP_MS ||
        isDistinctOverlap ||
        startsWithSpeakerDash(cue.text) ||
        buffer.length >= MAX_CUES_PER_FRAGMENT ||
        nextDurationMs > MAX_FRAGMENT_DURATION_MS
      ) {
        flush();
      }
    }

    buffer.push(cue);

    const bufferDurationMs = cue.endTime - buffer[0].startTime;
    if (
      endsSentence(cue.text) ||
      buffer.length >= MAX_CUES_PER_FRAGMENT ||
      bufferDurationMs >= MAX_FRAGMENT_DURATION_MS
    ) {
      flush();
    }
  }

  flush();
  return fragments;
}
