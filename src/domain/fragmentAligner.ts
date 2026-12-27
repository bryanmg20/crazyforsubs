import type { EpisodePart, PracticeFragment, TranscriptLine } from './models';

export interface AlignOptions {
  part?: EpisodePart;
  similarityThreshold?: number;
  backwardWindow?: number;
  forwardWindow?: number;
  maxSpan?: number;
  startPointer?: number;
  ignoreDistancePenalty?: boolean;
}

export interface AlignResult {
  fragment: PracticeFragment;
  nextPointer: number;
  score: number;
}

const DEFAULT_THRESHOLD = 0.48;
const DEFAULT_BACKWARD_WINDOW = 2;
const DEFAULT_FORWARD_WINDOW = 25;
const DEFAULT_MAX_SPAN = 3;
const RECOVERY_FALLBACK_COUNT = 3;
const RECOVERY_FORWARD_WINDOW = 120;
const RECOVERY_BACKWARD_WINDOW = 10;
const RECOVERY_THRESHOLD_MIN = 0.56;
const GLOBAL_LOCK_THRESHOLD_MIN = 0.6;
const GLOBAL_RELOCK_THRESHOLD_MIN = 0.62;
const MID_EPISODE_START_MS = 45_000;
const SEGMENT_JUMP_GAP_MS = 30_000;
const MAX_DISTANCE_PENALTY = 0.05;
const BACKFILL_LOOKBACK_FRAGMENTS = 5;
const BACKFILL_LOOKBACK_LINES = 12;

function isDistinctiveForGlobalLock(text: string): boolean {
  const norm = normalizeForAlignment(text);
  return tokenize(norm).length >= 3;
}

export function normalizeForAlignment(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/%/g, ' percent ')
    .replace(/\by'know\b|\byknow\b/g, 'you know')
    .replace(/\bgotta\b/g, 'got to')
    .replace(/\bgonna\b/g, 'going to')
    .replace(/\bwanna\b/g, 'want to')
    .replace(/\bc'mon\b|\bcmon\b/g, 'come on')
    .replace(/(?:^|\s)'cause\b/g, ' because')
    .replace(/\boutta\b/g, 'out of')
    .replace(/\bkinda\b/g, 'kind of')
    .replace(/\bsorta\b/g, 'sort of')
    .replace(/\bya\b/g, 'you')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(normalized: string): string[] {
  return normalized ? normalized.split(' ') : [];
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }

  return prev[b.length];
}

function tokenJaccard(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 && tokensB.length === 0) return 1;
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const countsB = new Map<string, number>();
  for (const t of tokensB) {
    countsB.set(t, (countsB.get(t) ?? 0) + 1);
  }

  let intersection = 0;
  for (const t of tokensA) {
    const remaining = countsB.get(t) ?? 0;
    if (remaining > 0) {
      intersection += 1;
      countsB.set(t, remaining - 1);
    }
  }

  const union = tokensA.length + tokensB.length - intersection;
  return union === 0 ? 0 : intersection / union;
}

function tokenRecall(queryTokens: string[], candidateTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  const candidateSet = new Set(candidateTokens);
  let hits = 0;
  for (const t of queryTokens) {
    if (candidateSet.has(t)) hits += 1;
  }
  return hits / queryTokens.length;
}

export function computeSimilarity(a: string, b: string): number {
  const normA = normalizeForAlignment(a);
  const normB = normalizeForAlignment(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = tokenize(normA);
  const tokensB = tokenize(normB);

  const jaccard = tokenJaccard(tokensA, tokensB);
  const recall = tokenRecall(tokensA, tokensB);

  const maxLen = Math.max(normA.length, normB.length);
  const levSim = maxLen === 0 ? 0 : 1 - levenshteinDistance(normA, normB) / maxLen;

  // Combine Jaccard + Levenshtein, giving abridged Netflix queries a gentle recall boost
  const blended = Math.max(0.65 * jaccard + 0.35 * levSim, 0.45 * jaccard + 0.3 * recall + 0.25 * levSim);
  return Math.min(1, Math.max(0, blended));
}

function getInitialWindow(
  lineCount: number,
  options?: AlignOptions,
): { start: number; end: number } {
  if (lineCount === 0) {
    return { start: 0, end: -1 };
  }
  if (typeof options?.startPointer === 'number') {
    const start = Math.max(0, Math.min(lineCount - 1, options.startPointer));
    const end = Math.min(lineCount - 1, start + (options.forwardWindow ?? DEFAULT_FORWARD_WINDOW));
    return { start, end };
  }
  if (options?.part === 2) {
    const start = Math.floor(lineCount * 0.35);
    const end = Math.min(lineCount - 1, Math.max(start + 25, Math.floor(lineCount * 0.72)));
    return { start, end };
  }
  return {
    start: 0,
    end: Math.min(lineCount - 1, Math.max(DEFAULT_FORWARD_WINDOW, 40)),
  };
}

export function alignSingleFragment(
  fragment: PracticeFragment,
  lines: readonly TranscriptLine[],
  pointer: number,
  options?: AlignOptions,
  windowOverride?: { start: number; end: number },
): AlignResult {
  if (lines.length === 0) {
    return {
      fragment: {
        ...fragment,
        startLineIndex: null,
        endLineIndex: null,
        isFallback: true,
      },
      nextPointer: pointer,
      score: 0,
    };
  }

  const threshold = options?.similarityThreshold ?? DEFAULT_THRESHOLD;
  const backward = options?.backwardWindow ?? DEFAULT_BACKWARD_WINDOW;
  const forward = options?.forwardWindow ?? DEFAULT_FORWARD_WINDOW;
  const maxSpan = options?.maxSpan ?? DEFAULT_MAX_SPAN;

  const winStart =
    windowOverride?.start ?? Math.max(0, Math.min(lines.length - 1, pointer - backward));
  const winEnd =
    windowOverride?.end ?? Math.min(lines.length - 1, Math.max(0, pointer) + forward);

  let bestSelectionScore = -Infinity;
  let bestMatchScore = 0;
  let bestStart = -1;
  let bestEnd = -1;

  for (let start = winStart; start <= winEnd; start += 1) {
    let combinedText = '';
    for (let span = 0; span < maxSpan && start + span < lines.length; span += 1) {
      combinedText = span === 0 ? lines[start].text : `${combinedText} ${lines[start + span].text}`;
      const rawScore = computeSimilarity(fragment.netflixText, combinedText);
      // Lightly prefer single-line matches unless a multi-line span improves score meaningfully
      const spanPenalty = span * 0.03;
      const matchScore = rawScore - spanPenalty;
      // Use a small, capped distance penalty only as a tie-breaker so wide/full searches
      // never reject a real match far from the pointer.
      const distancePenalty = options?.ignoreDistancePenalty
        ? 0
        : Math.min(MAX_DISTANCE_PENALTY, Math.max(0, start - pointer) * 0.0015);
      const selectionScore = matchScore - distancePenalty;

      if (
        selectionScore > bestSelectionScore ||
        (selectionScore === bestSelectionScore && rawScore > 0 && span < bestEnd - bestStart)
      ) {
        bestSelectionScore = selectionScore;
        bestMatchScore = matchScore;
        bestStart = start;
        bestEnd = start + span;
      }
    }
  }

  if (bestStart >= 0 && bestMatchScore >= threshold) {
    return {
      fragment: {
        ...fragment,
        startLineIndex: bestStart,
        endLineIndex: bestEnd,
        isFallback: false,
      },
      nextPointer: Math.min(lines.length - 1, bestEnd + 1),
      score: bestMatchScore,
    };
  }

  // Low-confidence fallback: keep Netflix text and DO NOT corrupt the monotonic pointer
  return {
    fragment: {
      ...fragment,
      startLineIndex: null,
      endLineIndex: null,
      isFallback: true,
    },
    nextPointer: pointer,
    score: bestMatchScore,
  };
}

export function alignFragments(
  fragments: readonly PracticeFragment[],
  lines: readonly TranscriptLine[],
  options?: AlignOptions,
): PracticeFragment[] {
  if (fragments.length === 0) {
    return [];
  }

  const aligned: PracticeFragment[] = [];
  const baseThreshold = options?.similarityThreshold ?? DEFAULT_THRESHOLD;
  const globalFloor = options?.part === 2 ? Math.floor(lines.length * 0.35) : 0;
  const isMidEpisodeStart =
    typeof options?.startPointer !== 'number' &&
    (fragments[0]?.startTime ?? 0) >= MID_EPISODE_START_MS;

  let pointer =
    typeof options?.startPointer === 'number'
      ? Math.max(0, Math.min(lines.length - 1, options.startPointer))
      : globalFloor;
  let hasMatchedAny = typeof options?.startPointer === 'number';
  let consecutiveFallbacks = 0;

  for (let i = 0; i < fragments.length; i += 1) {
    const fragment = fragments[i];
    const prevFrag = i > 0 ? fragments[i - 1] : null;
    const hasSegmentJump =
      prevFrag !== null && fragment.startTime - prevFrag.endTime > SEGMENT_JUMP_GAP_MS;

    let result: AlignResult;

    if (!hasMatchedAny) {
      // Try normal opening window first unless subtitles clearly begin mid-episode
      result = !isMidEpisodeStart
        ? alignSingleFragment(fragment, lines, pointer, options, getInitialWindow(lines.length, options))
        : {
            fragment: { ...fragment, startLineIndex: null, endLineIndex: null, isFallback: true },
            nextPointer: pointer,
            score: 0,
          };

      if (result.fragment.isFallback && lines.length > 0 && isDistinctiveForGlobalLock(fragment.netflixText)) {
        const globalAttempt = alignSingleFragment(
          fragment,
          lines,
          globalFloor,
          {
            ...options,
            similarityThreshold: Math.max(baseThreshold, GLOBAL_LOCK_THRESHOLD_MIN),
            ignoreDistancePenalty: true,
          },
          {
            start: globalFloor,
            end: lines.length - 1,
          },
        );
        if (!globalAttempt.fragment.isFallback) {
          result = globalAttempt;

          // Back-fill short fallback fragments immediately preceding the global anchor
          const anchorStart = result.fragment.startLineIndex;
          if (anchorStart !== null) {
            let backfillLimit = anchorStart - 1;
            for (let j = i - 1; j >= Math.max(0, i - BACKFILL_LOOKBACK_FRAGMENTS); j -= 1) {
              if (!aligned[j].isFallback || backfillLimit < 0) {
                break;
              }
              const backfillStart = Math.max(0, backfillLimit - BACKFILL_LOOKBACK_LINES);
              const backfill = alignSingleFragment(
                fragments[j],
                lines,
                backfillLimit,
                { ...options, ignoreDistancePenalty: true },
                { start: backfillStart, end: backfillLimit },
              );
              if (!backfill.fragment.isFallback && backfill.fragment.startLineIndex !== null) {
                aligned[j] = backfill.fragment;
                backfillLimit = backfill.fragment.startLineIndex - 1;
              }
            }
          }
        }
      }
    } else if (hasSegmentJump || consecutiveFallbacks >= RECOVERY_FALLBACK_COUNT) {
      // Wide forward recovery first (handles cut scenes >25 lines and moderate skips)
      result = alignSingleFragment(
        fragment,
        lines,
        pointer,
        {
          ...options,
          similarityThreshold: Math.max(baseThreshold, RECOVERY_THRESHOLD_MIN),
          ignoreDistancePenalty: true,
        },
        {
          start: Math.max(0, pointer - RECOVERY_BACKWARD_WINDOW),
          end: Math.min(lines.length - 1, pointer + RECOVERY_FORWARD_WINDOW),
        },
      );

      // If still unmatched on a segment jump or sustained drift, do a full-transcript re-lock
      if (
        result.fragment.isFallback &&
        (hasSegmentJump || consecutiveFallbacks >= RECOVERY_FALLBACK_COUNT + 1) &&
        lines.length > 0 &&
        isDistinctiveForGlobalLock(fragment.netflixText)
      ) {
        const relock = alignSingleFragment(
          fragment,
          lines,
          0,
          {
            ...options,
            similarityThreshold: Math.max(baseThreshold, GLOBAL_RELOCK_THRESHOLD_MIN),
            ignoreDistancePenalty: true,
          },
          {
            start: 0,
            end: lines.length - 1,
          },
        );
        if (!relock.fragment.isFallback) {
          result = relock;
        }
      }
    } else {
      result = alignSingleFragment(fragment, lines, pointer, options);
    }

    aligned.push(result.fragment);
    if (!result.fragment.isFallback) {
      hasMatchedAny = true;
      consecutiveFallbacks = 0;
      pointer = result.nextPointer;
    } else {
      consecutiveFallbacks += 1;
    }
  }

  return aligned;
}

export function nudgeAnchor(
  fragments: readonly PracticeFragment[],
  lines: readonly TranscriptLine[],
  fragmentIndex: number,
  delta: number,
  options?: AlignOptions,
): PracticeFragment[] {
  if (
    fragments.length === 0 ||
    lines.length === 0 ||
    fragmentIndex < 0 ||
    fragmentIndex >= fragments.length
  ) {
    return [...fragments];
  }

  const target = fragments[fragmentIndex];
  let baseLineIndex = target.startLineIndex;

  if (baseLineIndex === null) {
    // Derive anchor from nearest preceding aligned fragment, else 0
    baseLineIndex = 0;
    for (let i = fragmentIndex - 1; i >= 0; i -= 1) {
      const prior = fragments[i];
      if (prior.endLineIndex !== null) {
        baseLineIndex = Math.min(lines.length - 1, prior.endLineIndex + 1);
        break;
      }
    }
  }

  const newStart = Math.max(0, Math.min(lines.length - 1, baseLineIndex + delta));
  const updated: PracticeFragment[] = fragments.slice(0, fragmentIndex).map((f) => ({ ...f }));

  updated.push({
    ...target,
    startLineIndex: newStart,
    endLineIndex: newStart,
    isFallback: false,
  });

  if (fragmentIndex + 1 < fragments.length) {
    const tail = alignFragments(fragments.slice(fragmentIndex + 1), lines, {
      ...options,
      startPointer: Math.min(lines.length - 1, newStart + 1),
    });
    updated.push(...tail);
  }

  return updated;
}
