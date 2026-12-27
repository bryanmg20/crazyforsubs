import type { SubtitleCue } from '../../domain/models';

const DEFAULT_TICK_RATE = 10_000_000;
const DEFAULT_FRAME_RATE = 23.976;
const MAX_SUBTITLE_BINARY_BYTES = 512_000;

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

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

export function isEnglishTtml(xml: string): boolean {
  if (!xml || typeof xml !== 'string') {
    return false;
  }

  const cleaned = stripBom(xml);
  const ttTagMatch = cleaned.match(/<(?:[a-z0-9_-]+:)?tt\b([^>]*)>/i);
  if (!ttTagMatch) {
    return false;
  }

  const lang = getAttribute(ttTagMatch[1], 'xml:lang') ?? getAttribute(ttTagMatch[1], 'lang');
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

    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000 + subMs);
  }

  // Short WebVTT clock time: "MM:SS.mmm"
  const shortClockMatch = value.match(/^(\d{2}):(\d{2})\.(\d+)$/);
  if (shortClockMatch) {
    const minutes = Number.parseInt(shortClockMatch[1], 10);
    const seconds = Number.parseInt(shortClockMatch[2], 10);
    const subMs = Number.parseFloat(`0.${shortClockMatch[3]}`) * 1000;
    return Math.round((minutes * 60 + seconds) * 1000 + subMs);
  }

  return null;
}

export function parseTtml(xml: string): SubtitleCue[] {
  if (!xml || typeof xml !== 'string') {
    return [];
  }

  const cleaned = stripBom(xml);
  const ttTagMatch = cleaned.match(/<(?:[a-z0-9_-]+:)?tt\b([^>]*)>/i);
  const ttAttrs = ttTagMatch ? ttTagMatch[1] : '';
  const tickRateAttr = getAttribute(ttAttrs, 'ttp:tickRate');
  const frameRateAttr = getAttribute(ttAttrs, 'ttp:frameRate');

  const tickRate = tickRateAttr
    ? Number.parseFloat(tickRateAttr) || DEFAULT_TICK_RATE
    : DEFAULT_TICK_RATE;
  const frameRate = frameRateAttr
    ? Number.parseFloat(frameRateAttr) || DEFAULT_FRAME_RATE
    : DEFAULT_FRAME_RATE;

  const cues: SubtitleCue[] = [];
  const pRegex = /<(?:[a-z0-9_-]+:)?p\b([^>]*)>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?p>/gi;
  let match: RegExpExecArray | null;

  while ((match = pRegex.exec(cleaned)) !== null) {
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
        .replace(/<(?:[a-z0-9_-]+:)?br\s*\/?>/gi, ' ')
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

export function extractTtmlDocumentsFromBinary(buffer: ArrayBuffer): string[] {
  if (!buffer || buffer.byteLength < 40 || buffer.byteLength > MAX_SUBTITLE_BINARY_BYTES) {
    return [];
  }

  const decoded = stripBom(new TextDecoder('utf-8', { fatal: false }).decode(buffer));
  if (!decoded.includes('tt')) {
    return [];
  }

  // Matches plain XML TTML, BOM-prefixed XML TTML, and ISOBMFF stpp MP4-packaged TTML
  const docs: string[] = [];
  const docRegex = /<(?:([a-z0-9_-]+):)?tt\b[\s\S]*?<\/(?:\1:)?tt>/gi;
  let match: RegExpExecArray | null;
  while ((match = docRegex.exec(decoded)) !== null) {
    docs.push(match[0]);
  }
  return docs;
}

export function parseWebVtt(vtt: string): SubtitleCue[] {
  if (!vtt || typeof vtt !== 'string') {
    return [];
  }

  const cleaned = stripBom(vtt).replace(/\r\n?/g, '\n');
  if (!/^\s*WEBVTT\b/i.test(cleaned)) {
    return [];
  }

  const blocks = cleaned.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      continue;
    }

    const timingIndex = lines.findIndex((l) => l.includes('-->'));
    if (timingIndex === -1 || timingIndex >= lines.length - 1) {
      continue;
    }

    const timingLine = lines[timingIndex];
    const arrowMatch = timingLine.match(
      /^(\d{2}:\d{2}(?::\d{2})?\.\d+)\s*-->\s*(\d{2}:\d{2}(?::\d{2})?\.\d+)/,
    );
    if (!arrowMatch) {
      continue;
    }

    const startTime = parseTtmlTimestampMs(arrowMatch[1]);
    const endTime = parseTtmlTimestampMs(arrowMatch[2]);
    if (startTime === null || endTime === null || endTime <= startTime) {
      continue;
    }

    const text = decodeXmlEntities(
      lines
        .slice(timingIndex + 1)
        .join(' ')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (!text) {
      continue;
    }

    cues.push({ startTime, endTime, text });
  }

  cues.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  return cues;
}
