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

export function groupCuesIntoFragments(cues: readonly SubtitleCue[]): PracticeFragment[] {
  const fragments: PracticeFragment[] = [];
  let buffer: SubtitleCue[] = [];

  const flush = (): void => {
    if (buffer.length === 0) {
      return;
    }
    const first = buffer[0];
    const last = buffer[buffer.length - 1];
    const joinedText = buffer
      .map((cue) => cue.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (joinedText) {
      fragments.push({
        id: `frag-${fragments.length}`,
        startTime: first.startTime,
        endTime: last.endTime,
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
      const nextDurationMs = cue.endTime - bufferStart;

      if (
        gapMs > MAX_SILENCE_GAP_MS ||
        gapMs < OVERLAP_SPLIT_THRESHOLD_MS ||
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
