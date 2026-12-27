import { describe, expect, it } from 'vitest';
import { parseTranscriptHtml, splitIntoSentences } from '../../src/domain/transcriptParser';

describe('splitIntoSentences', () => {
  it('splits multi-sentence dialogue while ignoring abbreviations and ellipses', () => {
    expect(
      splitIntoSentences("Dr. Geller is here! Mr. Bing, wait... Is he ready? Yes, he is."),
    ).toEqual([
      'Dr. Geller is here!',
      'Mr. Bing, wait... Is he ready?',
      'Yes, he is.',
    ]);

    expect(splitIntoSentences('Mrs. Geller met St. Louis fans at 8 p.m. today.')).toEqual([
      'Mrs. Geller met St. Louis fans at 8 p.m. today.',
    ]);

    expect(splitIntoSentences('He said, "We were on a break!" And left.')).toEqual([
      'He said, "We were on a break!"',
      'And left.',
    ]);
  });
});

describe('parseTranscriptHtml', () => {
  it('parses Season 1 format with <b>, <font>, entities, and stage directions', () => {
    const html = `
      <html><head><title>Pilot</title></head>
      <body>
        <h1>The One Where Monica Gets a New Roommate</h1>
        <p>Written by: Marta Kauffman &amp; David Crane<br>
        Transcribed by: guineapig</p>
        <hr>
        <p>[Scene: Central Perk, Chandler, Joey, Phoebe, and Monica are there.]</p>
        <p><b>Monica:</b> There's nothing to tell! He's just some guy I work with!</p>
        <p><b>Chandler:</b> <font color="#0000FF">All right Joey, be nice.&nbsp; </font>So does he have a hump?</p>
        <p>(They all stare, bemused.)</p>
        <p><b>Phoebe:</b> Just, &rsquo;cause, I don&rsquo;t want her to go through what I went through with Carl- oh!</p>
        <p align="center"><b>Opening Credits</b></p>
        <p><b>End</b></p>
      </body></html>
    `;

    const lines = parseTranscriptHtml(html);
    expect(lines).toEqual([
      { index: 0, speaker: 'Monica', text: "There's nothing to tell!" },
      { index: 1, speaker: 'Monica', text: "He's just some guy I work with!" },
      { index: 2, speaker: 'Chandler', text: 'All right Joey, be nice.' },
      { index: 3, speaker: 'Chandler', text: 'So does he have a hump?' },
      {
        index: 4,
        speaker: 'Phoebe',
        text: "Just, 'cause, I don't want her to go through what I went through with Carl- oh!",
      },
    ]);
  });

  it('parses Season 9 PFTP format with .scene class and &quot; entities', () => {
    const html = `
      <html><head><style>.scene { color: blue; }</style></head>
      <body>
        <p>Written by: Andrew Reich &amp; Ted Cohen</p>
        <p class="scene">[Scene: Central Perk. Charlie, Joey and Rachel are on the couches]</p>
        <p><b>Charlie:</b> (while Joey's giving her a massage) Oh! That feels sooo good!</p>
        <p><b>Rachel:</b> Yeah, yeah... It's... &quot;climax your way to better skin&quot;.</p>
        <p align="center">Commercial Break</p>
      </body></html>
    `;

    const lines = parseTranscriptHtml(html);
    expect(lines).toEqual([
      { index: 0, speaker: 'Charlie', text: 'Oh!' },
      { index: 1, speaker: 'Charlie', text: 'That feels sooo good!' },
      { index: 2, speaker: 'Rachel', text: 'Yeah, yeah... It\'s... "climax your way to better skin".' },
    ]);
  });

  it('parses Season 10 .shtml wrapper pages with <strong>Name</strong>: and ignores sidebar links', () => {
    const html = `
      <html><head><title>Crazy For Friends - 1001</title></head>
      <body>
        <table><tr><td>
          Recent Updates: Scripts | Spoilers | Pictures
          <select><option>Season One</option></select>
          Episode 1001: Some Nav Text
        </td><td>
          <h3>1001 - The One After Joey And Rachel Kiss</h3>
          <p>Written by: Andrew Reich &amp; Ted Cohen<br>Transcribed by: Coffee Mug</p>
          <p>[Scene: Barbados, Monica and Chandler's Room.]</p>
          <p><strong>Monica</strong>: Oh, the way you crushed Mike at ping pong was such a turn-on. You wanna...? (plays with her finger)</p>
          <p><strong>Chandler</strong>: (smiling) You know, I'd love to, but I'm a little tired.</p>
        </td></tr></table>
      </body></html>
    `;

    const lines = parseTranscriptHtml(html);
    expect(lines).toEqual([
      {
        index: 0,
        speaker: 'Monica',
        text: 'Oh, the way you crushed Mike at ping pong was such a turn-on.',
      },
      { index: 1, speaker: 'Monica', text: 'You wanna...?' },
      {
        index: 2,
        speaker: 'Chandler',
        text: "You know, I'd love to, but I'm a little tired.",
      },
    ]);
  });

  it('normalizes ALL-CAPS speaker names and skips pure stage-direction turns', () => {
    const html = `
      <p>[Scene: Apartment]</p>
      <p>RACHEL: (crying)</p>
      <p>RACHEL: Oh my God! Is Dr. Greene coming?</p>
      <p>ROSS: No, he is staying at St. Luke's. Are you okay?</p>
    `;

    const lines = parseTranscriptHtml(html);
    expect(lines).toEqual([
      { index: 0, speaker: 'Rachel', text: 'Oh my God!' },
      { index: 1, speaker: 'Rachel', text: 'Is Dr. Greene coming?' },
      { index: 2, speaker: 'Ross', text: "No, he is staying at St. Luke's." },
      { index: 3, speaker: 'Ross', text: 'Are you okay?' },
    ]);
  });

  it('parses S05E22 broken <b> tags and Windows-1252 &#133; ellipses without dropping lines', () => {
    const html = `
      <p>[Scene: Monica's eye doctor's office]</p>
      <p>(Rachel heads for the door but is intercepted by the doctor.)</p>
      <b>
      <p>The Doctor:</b> Hi Rachel!</p>
      <p><b>Rachel:</b> Hey!</p>
      <b>
      <p>The Doctor: </b>I'm Dr. Miller. Monica told me you were a little nervous, but don't worry everything's gonna be just fine.</p>
      <p><b>Dr. Miller:</b> 1&#133;2&#133;3! (Rachel jerks back on 3.)</p>
    `;

    const lines = parseTranscriptHtml(html);
    expect(lines).toEqual([
      { index: 0, speaker: 'The Doctor', text: 'Hi Rachel!' },
      { index: 1, speaker: 'Rachel', text: 'Hey!' },
      { index: 2, speaker: 'The Doctor', text: "I'm Dr. Miller." },
      {
        index: 3,
        speaker: 'The Doctor',
        text: "Monica told me you were a little nervous, but don't worry everything's gonna be just fine.",
      },
      { index: 4, speaker: 'Dr. Miller', text: '1...2...3!' },
    ]);
  });

  it('preserves full sentences across hard-wrapped 80-column HTML <p> lines', () => {
    const html = `
      <p>[Scene: Central Perk]</p>
      <p><b>Rachel:</b> Y'know, I-I gotta tell ya, those eye drops are a miracle. My eye is a
100% better.</p>
      <p><b>Chandler:</b> I see, but once you get your first paycheck you'll be springing a big
hotel suite, right? I mean, lead in a movie, they must be paying you a lot?</p>
      <p><b>Joey:</b> Oh yeah! For every dollar Shutter Speed makes, one penny of it goes right
in Joey's pocket.</p>
      <p><b>Joey:</b> Did you not hear the plot of the movie? &quot;She's been dead for ten
years.&quot; I'm gonna be a millionaire!</p>
      <p><b>Ross:</b> I just wanna say good-bye to you guys <b>and</b> to see if you guys will
place a little bet for me, huh? Twenty bucks on black 15.</p>
    `;

    const lines = parseTranscriptHtml(html);
    expect(lines.map((l) => l.text)).toEqual([
      "Y'know, I-I gotta tell ya, those eye drops are a miracle.",
      'My eye is a 100% better.',
      "I see, but once you get your first paycheck you'll be springing a big hotel suite, right?",
      'I mean, lead in a movie, they must be paying you a lot?',
      'Oh yeah!',
      "For every dollar Shutter Speed makes, one penny of it goes right in Joey's pocket.",
      'Did you not hear the plot of the movie?',
      '"She\'s been dead for ten years."',
      "I'm gonna be a millionaire!",
      'I just wanna say good-bye to you guys and to see if you guys will place a little bet for me, huh?',
      'Twenty bucks on black 15.',
    ]);
  });
});
