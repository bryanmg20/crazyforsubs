import type { SubtitleCue } from '../../domain/models';

const DEFAULT_TICK_RATE = 10_000_000;
const DEFAULT_FRAME_RATE = 23.976;

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => {
      const replacement = XML_ENTITIES[name.toLowerCase()];
      return replacement !== undefined ? replacement : match;
    });
}

function getAttribute(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = attrs.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return match ? match[1].trim() : null;
}

export function isEnglishTtml(xml: string): boolean {
  if (!xml || typeof xml !== 'string') {
    return false;
  }

  const ttTagMatch = xml.match(/<tt\b([^>]*)>/i);
  if (!ttTagMatch) {
    return false;
  }

  const lang = getAttribute(ttTagMatch[1], 'xml:lang');
  if (!lang) {
    // Some TTML payloads omit xml:lang; allow them and rely on caller/URL context.
    return true;
  }

  return /^en(?:[-_]|$)/i.test(lang.trim());
}

export function parseTtmlTimestampMs(
  raw: string,
  tickRate: number = DEFAULT_TICK_RATE,
  frameRate: number = DEFAULT_FRAME_RATE,
): number | null {
  if (!raw) {
    return null;
  }
  const value = raw.trim();

  // Tick format: e.g. "123450000t"
  const tickMatch = value.match(/^(\d+(?:\.\d+)?)t$/i);
  if (tickMatch) {
    const ticks = Number.parseFloat(tickMatch[1]);
    return Number.isFinite(ticks) && tickRate > 0 ? Math.round((ticks / tickRate) * 1000) : null;
  }

  // Milliseconds: e.g. "12500ms"
  const msMatch = value.match(/^(\d+(?:\.\d+)?)ms$/i);
  if (msMatch) {
    const ms = Number.parseFloat(msMatch[1]);
    return Number.isFinite(ms) ? Math.round(ms) : null;
  }

  // Seconds: e.g. "12.5s"
  const secMatch = value.match(/^(\d+(?:\.\d+)?)s$/i);
  if (secMatch) {
    const sec = Number.parseFloat(secMatch[1]);
    return Number.isFinite(sec) ? Math.round(sec * 1000) : null;
  }

  // Clock time: "HH:MM:SS.mmm" or "HH:MM:SS:ff" or "HH:MM:SS"
  const clockMatch = value.match(/^(\d+):(\d{2}):(\d{2})(?:([.:])(\d+))?$/);
  if (clockMatch) {
    const hours = Number.parseInt(clockMatch[1], 10);
    const minutes = Number.parseInt(clockMatch[2], 10);
    const seconds = Number.parseInt(clockMatch[3], 10);
    const sep = clockMatch[4];
    const fracRaw = clockMatch[5];

    let subMs = 0;
    if (sep === '.' && fracRaw) {
      subMs = Number.parseFloat(`0.${fracRaw}`) * 1000;
    } else if (sep === ':' && fracRaw) {
      const frames = Number.parseInt(fracRaw, 10);
      subMs = frameRate > 0 ? (frames / frameRate) * 1000 : 0;
    }

    return Math.round(((hours * 3600 + minutes * 60 + seconds) * 1000) + subMs);
  }

  return null;
}

export function parseTtml(xml: string): SubtitleCue[] {
  if (!xml || typeof xml !== 'string') {
    return [];
  }

  const ttTagMatch = xml.match(/<tt\b([^>]*)>/i);
  const ttAttrs = ttTagMatch ? ttTagMatch[1] : '';
  const tickRateAttr = getAttribute(ttAttrs, 'ttp:tickRate');
  const frameRateAttr = getAttribute(ttAttrs, 'ttp:frameRate');

  const tickRate = tickRateAttr ? Number.parseFloat(tickRateAttr) || DEFAULT_TICK_RATE : DEFAULT_TICK_RATE;
  const frameRate = frameRateAttr
    ? Number.parseFloat(frameRateAttr) || DEFAULT_FRAME_RATE
    : DEFAULT_FRAME_RATE;

  const cues: SubtitleCue[] = [];
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;

  while ((match = pRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const innerHtml = match[2];

    const beginAttr = getAttribute(attrs, 'begin');
    const endAttr = getAttribute(attrs, 'end');
    const durAttr = getAttribute(attrs, 'dur');
    if (!beginAttr || (!endAttr && !durAttr)) {
      continue;
    }

    const startTime = parseTtmlTimestampMs(beginAttr, tickRate, frameRate);
    let endTime: number | null = null;
    if (endAttr) {
      endTime = parseTtmlTimestampMs(endAttr, tickRate, frameRate);
    } else if (durAttr && startTime !== null) {
      const durMs = parseTtmlTimestampMs(durAttr, tickRate, frameRate);
      endTime = durMs !== null ? startTime + durMs : null;
    }
    if (startTime === null || endTime === null || endTime <= startTime) {
      continue;
    }

    const plainText = decodeXmlEntities(
      innerHtml
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (!plainText) {
      continue;
    }

    cues.push({
      startTime,
      endTime,
      text: plainText,
    });
  }

  cues.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  return cues;
}
