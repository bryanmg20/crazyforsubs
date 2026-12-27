import { describe, expect, it } from 'vitest';
import {
  isEnglishTtml,
  parseTtml,
  parseTtmlTimestampMs,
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
});
