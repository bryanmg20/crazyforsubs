import { describe, expect, it } from 'vitest';
import {
  extractTtmlDocumentsFromBinary,
  isConflictingSubtitleTrack,
  isEnglishTtml,
  parseTtml,
  parseTtmlTimestampMs,
  parseWebVtt,
} from '../../src/adapters/netflix/ttmlParser';

describe('ttmlParser', () => {
  it('parses tick, clock, second, and millisecond timestamps', () => {
    expect(parseTtmlTimestampMs('125000000t', 10_000_000)).toBe(12_500);
    expect(parseTtmlTimestampMs('00:01:02.500')).toBe(62_500);
    expect(parseTtmlTimestampMs('00:00:10:12', 10_000_000, 24)).toBe(10_500);
    expect(parseTtmlTimestampMs('4.25s')).toBe(4_250);
    expect(parseTtmlTimestampMs('950ms')).toBe(950);
    expect(parseTtmlTimestampMs('invalid')).toBeNull();
  });

  it('detects English vs non-English TTML xml:lang', () => {
    expect(isEnglishTtml('<tt xml:lang="en" xmlns="http://www.w3.org/ns/ttml"></tt>')).toBe(true);
    expect(isEnglishTtml('<tt xml:lang="en-US"></tt>')).toBe(true);
    expect(isEnglishTtml('<tt xmlns="http://www.w3.org/ns/ttml"></tt>')).toBe(true);
    expect(isEnglishTtml('<tt xml:lang="es"></tt>')).toBe(false);
    expect(isEnglishTtml('<tt xml:lang="fr-CA"></tt>')).toBe(false);
    expect(isEnglishTtml('<html></html>')).toBe(false);
  });

  it('parses Netflix TTML cues with ticks, <br/>, spans, entities, and sorting', () => {
    const xml = `
      <?xml version="1.0" encoding="utf-8"?>
      <tt xml:lang="en" ttp:tickRate="10000000" xmlns="http://www.w3.org/ns/ttml">
        <body>
          <div>
            <p begin="40000000t" end="65000000t"><span style="s1">We &amp; Rachel<br/>were on a break!</span></p>
            <p begin="10000000t" end="30000000t">There&apos;s nothing to tell!</p>
            <p begin="70000000t" end="70000000t">Zero duration ignored</p>
            <p begin="80000000t" end="90000000t">   <br/>  </p>
          </div>
        </body>
      </tt>
    `;

    expect(parseTtml(xml)).toEqual([
      { startTime: 1000, endTime: 3000, text: "There's nothing to tell!" },
      { startTime: 4000, endTime: 6500, text: 'We & Rachel were on a break!' },
    ]);
  });

  it('parses clock-timestamp DFXP XML', () => {
    const xml = `
      <tt xml:lang="en-GB">
        <body><div>
          <p begin="00:00:05.200" end="00:00:08.450">How you doin&apos;?</p>
        </div></body>
      </tt>
    `;
    expect(parseTtml(xml)).toEqual([
      { startTime: 5200, endTime: 8450, text: "How you doin'?" },
    ]);
  });

  it('supports dur attribute and preserves overlapping dual-speaker cues', () => {
    const xml = `
      <tt xml:lang="en">
        <body><div>
          <p begin="00:00:10.000" dur="3.0s">My eye is a 100% better.</p>
          <p begin="00:00:10.500" dur="1200ms">Really?</p>
        </div></body>
      </tt>
    `;
    expect(parseTtml(xml)).toEqual([
      { startTime: 10000, endTime: 13000, text: 'My eye is a 100% better.' },
      { startTime: 10500, endTime: 11700, text: 'Really?' },
    ]);
  });

  it('parses UTF-8 BOM and namespace-prefixed <tt:p> TTML', () => {
    const xml = `\uFEFF<?xml version="1.0"?>
      <tt:tt lang="en-US" xmlns:tt="http://www.w3.org/ns/ttml">
        <tt:body><tt:div>
          <tt:p begin="00:00:02.000" end="00:00:03.500">Hi<tt:br/>Rachel!</tt:p>
        </tt:div></tt:body>
      </tt:tt>`;

    expect(isEnglishTtml(xml)).toBe(true);
    expect(parseTtml(xml)).toEqual([{ startTime: 2000, endTime: 3500, text: 'Hi Rachel!' }]);
  });

  it('extracts embedded TTML XML from ISOBMFF stpp binary MP4 buffers', () => {
    const xml =
      '<tt xml:lang="en"><body><div><p begin="00:01:00.000" end="00:01:02.000">We were on a break!</p></div></body></tt>';
    const encoder = new TextEncoder();
    const prefix = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x6d, 0x64, 0x61, 0x74]);
    const xmlBytes = encoder.encode(xml);
    const suffix = new Uint8Array([0x00, 0x00, 0x00, 0x00]);
    const combined = new Uint8Array(prefix.length + xmlBytes.length + suffix.length);
    combined.set(prefix, 0);
    combined.set(xmlBytes, prefix.length);
    combined.set(suffix, prefix.length + xmlBytes.length);

    const docs = extractTtmlDocumentsFromBinary(combined.buffer);
    expect(docs).toHaveLength(1);
    expect(parseTtml(docs[0])).toEqual([
      { startTime: 60000, endTime: 62000, text: 'We were on a break!' },
    ]);
  });

  it('parses WebVTT cues with MM:SS.mmm and HH:MM:SS.mmm timestamps', () => {
    const vtt = `WEBVTT

00:12.500 --> 00:15.000
<v Rachel>My eye is a</v>
100% better.

00:01:05.000 --> 00:01:07.250
<i>Really?</i>
`;
    expect(parseWebVtt(vtt)).toEqual([
      { startTime: 12500, endTime: 15000, text: 'My eye is a 100% better.' },
      { startTime: 65000, endTime: 67250, text: 'Really?' },
    ]);
  });

  it('detects pre-fetched next-episode subtitle tracks while allowing sequential segments', () => {
    const currentEpisode = [
      { startTime: 1000, endTime: 3000, text: 'Hey Stanley, your leading man is here!' },
      { startTime: 4000, endTime: 6500, text: 'Slight change of plans. We shut down.' },
      { startTime: 7000, endTime: 9500, text: "It's a money thing, we don't have any." },
      { startTime: 10000, endTime: 12000, text: "You're kidding right?" },
    ];

    // Sequential STPP chunk for the same episode does NOT conflict
    const nextChunkSameEpisode = [
      { startTime: 13000, endTime: 15000, text: "It's probably just temporary." },
      { startTime: 16000, endTime: 18000, text: 'Hang out? How long?' },
    ];
    expect(isConflictingSubtitleTrack(currentEpisode, nextChunkSameEpisode)).toBe(false);

    // Same episode re-fetched (identical text) does NOT conflict
    expect(isConflictingSubtitleTrack(currentEpisode, currentEpisode)).toBe(false);

    // Pre-fetched next episode (overlapping timestamps, unrelated dialogue) DOES conflict
    const prefetchedNextEpisode = [
      { startTime: 1200, endTime: 3200, text: "I'M GOING TO BE A MILLIONAIRE!" },
      { startTime: 4200, endTime: 6200, text: "LOOK, I DON'T HAVE IT ALL WORKED OUT YET" },
      { startTime: 7200, endTime: 9200, text: 'COME ON, IDENTICAL HANDS.' },
      { startTime: 10200, endTime: 12200, text: 'AGAIN I MUST GO BACK TO... HOW?' },
    ];
    expect(isConflictingSubtitleTrack(currentEpisode, prefetchedNextEpisode)).toBe(true);
  });
});
