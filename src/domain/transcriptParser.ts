import type { TranscriptLine } from './models';

export const TRANSCRIPT_PARSER_VERSION = 2;

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  hellip: '...',
  mdash: '—',
  ndash: '–',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  copy: '©',
};

const ABBREVIATIONS = new Set([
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
  'eg',
  'ie',
  'am',
  'pm',
  'us',
  'uk',
  'no',
]);

const NON_DIALOGUE_SPEAKERS = new Set([
  'written by',
  'directed by',
  'teleplay by',
  'story by',
  'transcribed by',
  'additional transcribing by',
  'with help from',
  'note',
  'recent updates',
  'scene',
  'time lapse',
  'opening credits',
  'closing credits',
  'commercial break',
  'end',
  'episode',
  'part',
  'act',
]);

const NON_DIALOGUE_LINE_RE =
  /^(?:opening credits|closing credits|commercial break|the end|end|time lapse|written by\b|directed by\b|teleplay by\b|story by\b|transcribed by\b|additional transcribing by\b|with help from\b|with minor adjustments by\b|note\s*:|recent updates\s*:|scene\s*:|flashback\b|fade (?:in|out)\b|dissolve to\b|cut to\b|to be continued\b|last episode of friends\b|friends\s*[-–]\s*\d{3,4})/i;

const WIN1252_ENTITIES: Record<number, string> = {
  133: '...',
  145: "'",
  146: "'",
  147: '"',
  148: '"',
  150: '–',
  151: '—',
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (code in WIN1252_ENTITIES) return WIN1252_ENTITIES[code];
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      if (code in WIN1252_ENTITIES) return WIN1252_ENTITIES[code];
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => {
      const replacement = NAMED_ENTITIES[name.toLowerCase()];
      return replacement !== undefined ? replacement : match;
    });
}

function normalizeSmartPunctuation(text: string): string {
  return text
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripBracketsAndDirections(text: string): string {
  // Remove [Scene: ...] and other square-bracketed directions
  let cleaned = text.replace(/\[[^\]]*\]/g, ' ');
  // Remove parenthetical stage directions like (laughs) or (mortified)
  cleaned = cleaned.replace(/\([^)]*\)/g, ' ');
  return cleaned;
}

function normalizeSpeakerName(raw: string): string {
  const trimmed = raw
    .replace(/[\[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!trimmed) {
    return trimmed;
  }

  // Convert ALL-CAPS speaker names (e.g. "RACHEL", "DR. GABLEHAUSER") to Title Case
  const lettersOnly = trimmed.replace(/[^A-Za-z]/g, '');
  if (lettersOnly.length > 1 && lettersOnly === lettersOnly.toUpperCase()) {
    return trimmed
      .toLowerCase()
      .replace(/(^|[\s.'-])([a-z])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
  }

  return trimmed;
}

function isAbbreviationBeforeDot(text: string, dotIndex: number): boolean {
  // Check ellipsis ("...")
  if (text[dotIndex - 1] === '.' || text[dotIndex + 1] === '.') {
    return true;
  }

  const prefix = text.slice(0, dotIndex);
  const wordMatch = prefix.match(/(?:^|[\s([{"'])([A-Za-z.]+)$/);
  if (!wordMatch) {
    return false;
  }

  // Do not treat possessive "'s." as a single-letter initial
  const tokenStart = prefix.length - wordMatch[1].length;
  if (tokenStart > 0 && prefix[tokenStart - 1] === "'") {
    return false;
  }

  const token = wordMatch[1];
  const bare = token.replace(/\./g, '').toLowerCase();

  // Common abbreviations like Mr., Mrs., Dr., Ms., St., e.g., i.e., U.S., C.H.E.E.S.E.
  if (ABBREVIATIONS.has(bare)) {
    return true;
  }

  // Dotted initialisms like "e.g" or "U.S" or single-letter initials "J."
  if (/^[a-z]$/i.test(token) || /^(?:[a-z]\.)+[a-z]$/i.test(token)) {
    return true;
  }

  return false;
}

export function splitIntoSentences(text: string): string[] {
  const normalized = normalizeSmartPunctuation(text);
  if (!normalized) {
    return [];
  }

  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch !== '.' && ch !== '?' && ch !== '!') {
      continue;
    }

    if (ch === '.' && isAbbreviationBeforeDot(normalized, i)) {
      continue;
    }

    // Consume consecutive sentence terminators (e.g., "?!", "!!")
    let end = i;
    while (
      end + 1 < normalized.length &&
      (normalized[end + 1] === '.' || normalized[end + 1] === '?' || normalized[end + 1] === '!')
    ) {
      end += 1;
    }

    // Include closing quotes immediately attached to the terminator
    while (
      end + 1 < normalized.length &&
      (normalized[end + 1] === '"' || normalized[end + 1] === "'")
    ) {
      end += 1;
    }

    const nextChar = normalized[end + 1];
    const atEnd = end + 1 >= normalized.length;
    const followedByBreak = nextChar === ' ' || nextChar === undefined;

    if (atEnd || followedByBreak) {
      // Only split when the next sentence looks like a new sentence start or we are at the end
      const afterSpace = normalized.slice(end + 1).trimStart();
      const looksLikeNewSentence =
        atEnd ||
        afterSpace.length === 0 ||
        /^["'—–-]?[A-Z0-9]/.test(afterSpace);

      if (looksLikeNewSentence) {
        const piece = normalized.slice(start, end + 1).trim();
        if (piece) {
          sentences.push(piece);
        }
        start = end + 1;
        while (start < normalized.length && normalized[start] === ' ') {
          start += 1;
        }
        i = start - 1;
      }
    }
  }

  const tail = normalized.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }

  return sentences;
}

function isLikelyDialogueSpeaker(rawSpeaker: string): boolean {
  const cleaned = rawSpeaker.trim();
  if (!cleaned || cleaned.length > 32) {
    return false;
  }

  const lowered = cleaned.toLowerCase();
  if (NON_DIALOGUE_SPEAKERS.has(lowered)) {
    return false;
  }

  // Exclude timestamps or episode headers like "1001" or "http"
  if (/https?|www\.|^\d+$/i.test(cleaned)) {
    return false;
  }

  // Require speaker name to start with a letter and have at most 4 words
  if (!/^[A-Za-z][A-Za-z0-9\s.'&/-]*$/.test(cleaned)) {
    return false;
  }

  const wordCount = cleaned.split(/\s+/).length;
  return wordCount <= 4;
}

function extractBlocks(html: string): string[] {
  // Strip head, script, style, select (navigation dropdowns on .shtml), and HTML comments
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<select\b[^>]*>[\s\S]*?<\/select>/gi, ' ');

  // Remove the navigation table links found on Season 10 .shtml wrapper pages
  // by focusing on the content section after the first "Written by:" / "Transcribed by:" / "[Scene:" marker
  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) {
    cleaned = bodyMatch[1];
  }

  const dialogueStart = cleaned.search(/\[Scene\s*:|<(?:p|b|strong)[^>]*>\s*(?:Written by|Transcribed by)\s*:|(?:<b>|<strong>)\s*(?:Rachel|Ross|Monica|Chandler|Joey|Phoebe)\s*(?::\s*<\/(?:b|strong)>|<\/(?:b|strong)>\s*:)/i);
  if (dialogueStart > 0) {
    cleaned = cleaned.slice(dialogueStart);
  }

  // livesinabox.com hard-wraps HTML <p> paragraphs at ~80 columns with raw newlines.
  // Collapse raw newlines into spaces BEFORE converting block tags/breaks into delimiters
  // so wrapped sentences are never truncated mid-line.
  if (/<(?:p|div|br|tr|li|h[1-6]|blockquote)\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\r?\n|\r/g, ' ');
  }

  // Split on block-level HTML tags
  const rawBlocks = cleaned
    .replace(/<\/?(?:p|div|tr|li|h[1-6]|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n')
    .split(/\n+/);

  return rawBlocks;
}

function cleanDialogueText(text: string): string {
  const withoutBrackets = stripBracketsAndDirections(text);
  const normalized = normalizeSmartPunctuation(withoutBrackets);
  // Skip lines that only contain punctuation/dashes after stripping stage directions
  if (!/[A-Za-z0-9]/.test(normalized)) {
    return '';
  }
  return normalized;
}

export function parseTranscriptHtml(html: string): TranscriptLine[] {
  if (!html || typeof html !== 'string') {
    return [];
  }

  const blocks = extractBlocks(html);
  const lines: TranscriptLine[] = [];

  for (const rawBlock of blocks) {
    // Preserve simple spacing when removing tags so "<b>Monica:</b>Hi" stays readable
    const withoutTags = rawBlock
      .replace(/<\/(?:b|strong)>/gi, ' ')
      .replace(/<[^>]+>/g, '');

    const decoded = normalizeSmartPunctuation(decodeHtmlEntities(withoutTags));
    if (!decoded) {
      continue;
    }

    if (NON_DIALOGUE_LINE_RE.test(decoded)) {
      continue;
    }

    // Match "Speaker: dialogue" (handling optional stage direction before/after colon)
    const turnMatch = decoded.match(/^([A-Za-z][A-Za-z0-9\s.'&/-]{0,31}?)\s*:\s*(.+)$/);
    if (!turnMatch) {
      continue;
    }

    const rawSpeaker = turnMatch[1].trim();
    if (!isLikelyDialogueSpeaker(rawSpeaker)) {
      continue;
    }

    const speaker = normalizeSpeakerName(rawSpeaker);
    const cleanedText = cleanDialogueText(turnMatch[2]);
    if (!cleanedText) {
      continue;
    }

    if (NON_DIALOGUE_LINE_RE.test(cleanedText)) {
      continue;
    }

    const sentences = splitIntoSentences(cleanedText);
    for (const sentence of sentences) {
      if (!/[A-Za-z0-9]/.test(sentence)) {
        continue;
      }
      lines.push({
        index: lines.length,
        speaker,
        text: sentence,
      });
    }
  }

  return lines;
}
