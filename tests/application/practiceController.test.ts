import { describe, expect, it } from 'vitest';
import type {
  PlayerPort,
  SubtitleSourcePort,
  SubtitleTrackAvailability,
} from '../../src/application/ports';
import { PracticeController } from '../../src/application/practiceController';
import {
  DEFAULT_SETTINGS,
  type EpisodeRef,
  type SubtitleCue,
  type TranscriptLine,
} from '../../src/domain/models';

class FakePlayer implements PlayerPort {
  currentTimeMs = 0;
  paused = true;
  playbackRate = 1;
  seekCalls: number[] = [];
  playCalls = 0;
  pauseCalls = 0;

  private timeHandlers = new Set<(ms: number) => void>();
  private stateHandlers = new Set<(paused: boolean) => void>();

  getCurrentTimeMs(): number {
    return this.currentTimeMs;
  }

  isPaused(): boolean {
    return this.paused;
  }

  async play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    this.stateHandlers.forEach((h) => h(false));
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    this.stateHandlers.forEach((h) => h(true));
  }

  async seek(timeMs: number): Promise<void> {
    this.seekCalls.push(timeMs);
    this.currentTimeMs = timeMs;
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
  }

  onTimeUpdate(handler: (timeMs: number) => void) {
    this.timeHandlers.add(handler);
    return () => this.timeHandlers.delete(handler);
  }

  onPlayStateChange(handler: (isPaused: boolean) => void) {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  emitTime(ms: number): void {
    this.currentTimeMs = ms;
    this.timeHandlers.forEach((h) => h(ms));
  }
}

class FakeSubtitleSource implements SubtitleSourcePort {
  hidden = false;
  private fullHandlers = new Set<(cues: SubtitleCue[]) => void>();
  private liveHandlers = new Set<(cue: SubtitleCue | null) => void>();
  private statusHandlers = new Set<(status: SubtitleTrackAvailability) => void>();

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
  }

  onFullTrack(handler: (cues: SubtitleCue[]) => void) {
    this.fullHandlers.add(handler);
    return () => this.fullHandlers.delete(handler);
  }

  onLiveCue(handler: (cue: SubtitleCue | null) => void) {
    this.liveHandlers.add(handler);
    return () => this.liveHandlers.delete(handler);
  }

  onSubtitlesStatus(handler: (status: SubtitleTrackAvailability) => void) {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  emitFullTrack(cues: SubtitleCue[]): void {
    this.fullHandlers.forEach((h) => h(cues));
  }

  emitLiveCue(cue: SubtitleCue | null): void {
    this.liveHandlers.forEach((h) => h(cue));
  }

  emitStatus(status: SubtitleTrackAvailability): void {
    this.statusHandlers.forEach((h) => h(status));
  }
}

const EPISODE: EpisodeRef = {
  episodeId: 'S01E01',
  season: 1,
  episode: 1,
  title: 'The One Where Monica Gets a Roommate',
  url: 'season1/101pilot.htm',
};

const LINES: TranscriptLine[] = [
  { index: 0, speaker: 'Monica', text: "There's nothing to tell!" },
  { index: 1, speaker: 'Monica', text: "He's just some guy I work with!" },
  { index: 2, speaker: 'Joey', text: 'Come on, you are going out with him!' },
];

const CUES: SubtitleCue[] = [
  { startTime: 1000, endTime: 2500, text: "There's nothing to tell!" },
  { startTime: 4000, endTime: 5500, text: "He's just some guy I work with!" },
  { startTime: 7000, endTime: 8500, text: 'Come on, you are going out with him!' },
];

describe('PracticeController', () => {
  it('auto-pauses at fragment endTime + endBufferMs and supports repeat/next/previous', async () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      endBufferMs: 200,
    });

    controller.setEpisodeData(EPISODE, LINES);
    subs.emitFullTrack(CUES);
    await player.play();

    // Active on fragment 0
    player.emitTime(1500);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);
    expect(controller.getSnapshot().isRevealed).toBe(false);

    // Toggle reveal (V)
    controller.toggleReveal();
    expect(controller.getSnapshot().isRevealed).toBe(true);

    // Not yet past endBufferMs (2500 + 200 = 2700)
    player.emitTime(2600);
    expect(player.pauseCalls).toBe(0);

    // Reaches end + buffer -> auto-pause
    player.emitTime(2750);
    expect(player.pauseCalls).toBe(1);
    expect(controller.getSnapshot().isPaused).toBe(true);

    // Repeat (R) seeks with 100ms lead-in and plays
    await controller.repeat();
    expect(player.seekCalls.at(-1)).toBe(900);
    expect(player.paused).toBe(false);

    // Next (N) while playing jumps directly to fragment 1 and hides text
    await controller.next();
    expect(controller.getSnapshot().currentFragmentIndex).toBe(1);
    expect(controller.getSnapshot().isRevealed).toBe(false);
    expect(player.seekCalls.at(-1)).toBe(3900);

    // Previous (B) jumps back to fragment 0
    await controller.previous();
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);
    expect(player.seekCalls.at(-1)).toBe(900);

    // Previous (B) on fragment 0 replays fragment 0
    await controller.previous();
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);
    expect(player.seekCalls.at(-1)).toBe(900);
  });

  it('restores subtitles and resets playbackRate to 1.0x when Practice Mode is turned OFF', () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      playbackRate: 0.85,
    });

    expect(subs.hidden).toBe(true);
    expect(player.playbackRate).toBe(0.85);

    controller.setPracticeEnabled(false);
    expect(subs.hidden).toBe(false);
    expect(player.playbackRate).toBe(1);

    controller.setPracticeEnabled(true);
    expect(subs.hidden).toBe(true);
    expect(player.playbackRate).toBe(0.85);
  });

  it('nudges alignment +1 / -1 immediately and updates displayed transcript lines', () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs);

    controller.setEpisodeData(EPISODE, LINES);
    subs.emitFullTrack(CUES);
    player.emitTime(1200);

    expect(controller.getSnapshot().displayLines[0]?.text).toBe("There's nothing to tell!");

    controller.nudgeAlignment(1);
    expect(controller.getSnapshot().displayLines[0]?.text).toBe(
      "He's just some guy I work with!",
    );

    controller.nudgeAlignment(-1);
    expect(controller.getSnapshot().displayLines[0]?.text).toBe("There's nothing to tell!");
  });

  it('tracks visited history in DOM-fallback mode for previous navigation', async () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs);

    controller.setEpisodeData(EPISODE, LINES);
    subs.emitLiveCue(CUES[0]);
    subs.emitLiveCue(CUES[1]);

    expect(controller.getSnapshot().isFullTrackLoaded).toBe(false);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(1);

    await controller.previous();
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);
    expect(player.seekCalls.at(-1)).toBe(900);
  });

  it('does not re-pause across silence gap when resuming with next()', async () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      endBufferMs: 200,
    });

    controller.setEpisodeData(EPISODE, LINES);
    subs.emitFullTrack(CUES);
    await player.play();

    player.emitTime(1500);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);

    // Auto-pause at fragment 0 end + buffer (2500 + 200 = 2700)
    player.emitTime(2750);
    expect(player.pauseCalls).toBe(1);
    expect(controller.getSnapshot().isPaused).toBe(true);

    // Resume into fragment 1 and cross the gap (2900ms, 3500ms, 4200ms)
    await controller.next();
    expect(controller.getSnapshot().currentFragmentIndex).toBe(1);
    expect(player.paused).toBe(false);

    player.emitTime(2900);
    player.emitTime(3500);
    player.emitTime(4200);
    expect(player.pauseCalls).toBe(1);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(1);

    // Auto-pause triggers cleanly at fragment 1 end + buffer (5500 + 200 = 5700)
    player.emitTime(5750);
    expect(player.pauseCalls).toBe(2);
    expect(controller.getSnapshot().isPaused).toBe(true);
  });

  it('surfaces missing_subtitles status when subtitles are unavailable', () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs);

    controller.setEpisodeData(EPISODE, LINES);
    subs.emitStatus('missing');
    expect(controller.getSnapshot().status).toBe('missing_subtitles');

    subs.emitStatus('available');
    expect(controller.getSnapshot().status).toBe('ready');
  });

  it('supports Watch mode (clean subtitles without auto-pause, 1.0x speed, active cue state)', async () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      mode: 'practice',
      playbackRate: 0.85,
      autoPause: true,
    });

    controller.setEpisodeData(EPISODE, LINES);
    subs.emitFullTrack(CUES);

    controller.setMode('watch');
    expect(subs.hidden).toBe(true);
    expect(player.playbackRate).toBe(1);
    expect(controller.getSnapshot().isRevealed).toBe(true);

    await player.play();
    player.emitTime(1500);
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(true);

    // Past fragment 0 end + buffer -> does NOT auto-pause in Watch mode
    player.emitTime(2800);
    expect(player.pauseCalls).toBe(0);
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(false);

    // Enters fragment 1 -> active again
    player.emitTime(4200);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(1);
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(true);

    // Off restores native Netflix captions at 1.0x
    controller.setMode('off');
    expect(subs.hidden).toBe(false);
    expect(player.playbackRate).toBe(1);

    // Returning to Practice re-applies configured speed and hides native captions
    controller.setMode('practice');
    expect(subs.hidden).toBe(true);
    expect(player.playbackRate).toBe(0.85);
  });

  it('switches immediately across rapid back-to-back cues in Watch mode without buffer swallowing', async () => {
    const rapidLines: TranscriptLine[] = [
      { index: 0, speaker: 'The Doctor', text: 'Hi Rachel!' },
      { index: 1, speaker: 'Rachel', text: 'Hey!' },
      { index: 2, speaker: 'The Doctor', text: "I'm Dr. Miller." },
    ];
    const rapidCues: SubtitleCue[] = [
      { startTime: 433000, endTime: 433700, text: 'Hi Rachel!' },
      { startTime: 433720, endTime: 434100, text: 'Hey!' },
      { startTime: 434120, endTime: 435500, text: "I'm Dr. Miller." },
    ];

    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      mode: 'watch',
      endBufferMs: 400,
    });

    controller.setEpisodeData(EPISODE, rapidLines);
    subs.emitFullTrack(rapidCues);
    await player.play();

    player.emitTime(433050);
    expect(controller.getSnapshot().displayLines[0]?.text).toBe('Hi Rachel!');
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(true);

    // Even inside previous cue's 400ms buffer, the next rapid cue MUST appear immediately
    player.emitTime(433750);
    expect(controller.getSnapshot().displayLines[0]?.text).toBe('Hey!');
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(true);

    player.emitTime(434150);
    expect(controller.getSnapshot().displayLines[0]?.text).toBe("I'm Dr. Miller.");
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(true);
  });

  it('clamps Practice auto-pause before the next rapid cue starts', async () => {
    const rapidLines: TranscriptLine[] = [
      { index: 0, speaker: 'The Doctor', text: 'Hi Rachel!' },
      { index: 1, speaker: 'Rachel', text: 'Hey!' },
    ];
    const rapidCues: SubtitleCue[] = [
      { startTime: 1000, endTime: 1600, text: 'Hi Rachel!' },
      { startTime: 1650, endTime: 2200, text: 'Hey!' },
    ];

    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      mode: 'practice',
      autoPause: true,
      endBufferMs: 400,
    });

    controller.setEpisodeData(EPISODE, rapidLines);
    subs.emitFullTrack(rapidCues);
    await player.play();

    player.emitTime(1200);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);

    // Clamped pause target is Math.min(1600+400, Math.max(1600, 1650-20)) = 1630
    player.emitTime(1635);
    expect(player.pauseCalls).toBe(1);
    expect(controller.getSnapshot().currentFragmentIndex).toBe(0);
  });

  it('keeps both simultaneous speakers visible and continues longer sentence after short overlap ends', async () => {
    const lines: TranscriptLine[] = [
      { index: 0, speaker: 'Rachel', text: 'My eye is a 100% better.' },
      { index: 1, speaker: 'Monica', text: 'Really?' },
    ];
    const cues: SubtitleCue[] = [
      { startTime: 1000, endTime: 4000, text: 'My eye is a 100% better.' },
      { startTime: 1500, endTime: 2500, text: 'Really?' },
    ];

    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      mode: 'watch',
    });

    controller.setEpisodeData(EPISODE, lines);
    subs.emitFullTrack(cues);
    await player.play();

    // Only Rachel speaking
    player.emitTime(1200);
    expect(controller.getSnapshot().activeDisplayLines.map((l) => l.text)).toEqual([
      'My eye is a 100% better.',
    ]);

    // Both Rachel and Monica speaking simultaneously
    player.emitTime(1800);
    expect(controller.getSnapshot().activeDisplayLines.map((l) => l.text)).toEqual([
      'My eye is a 100% better.',
      'Really?',
    ]);

    // Monica finished, Rachel is still speaking -> Rachel MUST stay visible!
    player.emitTime(3000);
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(true);
    expect(controller.getSnapshot().activeDisplayLines.map((l) => l.text)).toEqual([
      'My eye is a 100% better.',
    ]);

    // Both finished + grace tail elapsed -> cleared
    player.emitTime(4300);
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(false);
    expect(controller.getSnapshot().activeDisplayLines).toEqual([]);
  });

  it('shows both speakers when cues share the exact same startTime', async () => {
    const lines: TranscriptLine[] = [
      { index: 0, speaker: 'Joey', text: 'Hey!' },
      { index: 1, speaker: 'Chandler', text: 'Wait up!' },
    ];
    const cues: SubtitleCue[] = [
      { startTime: 2000, endTime: 3200, text: 'Hey!' },
      { startTime: 2000, endTime: 3500, text: 'Wait up!' },
    ];

    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      mode: 'watch',
    });

    controller.setEpisodeData(EPISODE, lines);
    subs.emitFullTrack(cues);
    await player.play();

    player.emitTime(2100);
    expect(controller.getSnapshot().activeDisplayLines.map((l) => l.text)).toEqual([
      'Hey!',
      'Wait up!',
    ]);
  });

  it('locks onto the right transcript line when scrubbing mid-episode in DOM-fallback mode', () => {
    const filler = Array.from({ length: 80 }, (_, i) => ({
      index: i,
      speaker: 'Ross',
      text: `Earlier episode line number ${i} about dinosaurs.`,
    }));
    const targetLines: TranscriptLine[] = [
      ...filler,
      { index: 80, speaker: 'Rachel', text: 'My eye is a 100% better.' },
      { index: 81, speaker: 'Monica', text: "They're still in my coat." },
    ];

    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, {
      ...DEFAULT_SETTINGS,
      mode: 'watch',
    });

    controller.setEpisodeData(EPISODE, targetLines);
    // User scrubbed straight to 7:13 (433s) without TTML full track loaded
    subs.emitLiveCue({ startTime: 433000, endTime: 435000, text: 'My eye is a 100 percent better.' });
    expect(controller.getSnapshot().currentFragment?.isFallback).toBe(false);
    expect(controller.getSnapshot().currentFragment?.startLineIndex).toBe(80);
    expect(controller.getSnapshot().activeDisplayLines[0]?.text).toBe('My eye is a 100% better.');

    // SDH-only live cue clears active state cleanly
    subs.emitLiveCue({ startTime: 435500, endTime: 436500, text: '[laughs]' });
    expect(controller.getSnapshot().isFragmentActiveNow).toBe(false);
    expect(controller.getSnapshot().activeDisplayLines).toEqual([]);
  });

  it('ignores identical full-track cue emissions to avoid redundant re-alignment', () => {
    const player = new FakePlayer();
    const subs = new FakeSubtitleSource();
    const controller = new PracticeController(player, subs, { ...DEFAULT_SETTINGS });

    controller.setEpisodeData(EPISODE, LINES);
    const cues: SubtitleCue[] = [
      { startTime: 1000, endTime: 2500, text: "There's nothing to tell!" },
      { startTime: 3000, endTime: 4500, text: "He's just some guy I work with!" },
    ];
    subs.emitFullTrack(cues);

    let emitCount = 0;
    controller.subscribe(() => {
      emitCount += 1;
    });
    // Initial subscribe call emits once
    expect(emitCount).toBe(1);

    // Re-emitting identical cues (cloned array) should be a no-op
    subs.emitFullTrack(cues.map((c) => ({ ...c })));
    expect(emitCount).toBe(1);

    // Adding a genuinely new cue should rebuild and emit
    subs.emitFullTrack([
      ...cues,
      { startTime: 5000, endTime: 7000, text: 'Come on, you are going out with him!' },
    ]);
    expect(emitCount).toBe(2);
    expect(controller.getSnapshot().totalFragments).toBe(3);
  });
});
