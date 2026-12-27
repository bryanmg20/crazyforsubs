import type { PracticeSnapshot, TranscriptLine } from '../../domain/models';

const OVERLAY_HOST_ID = 'crazyforsubs-video-overlay';

const OVERLAY_CSS = `
:host {
  position: absolute;
  left: 50%;
  bottom: 11%;
  transform: translateX(-50%);
  width: min(84%, 980px);
  z-index: 2147483640;
  pointer-events: none;
  text-align: center;
  display: block;
}

.cue-box {
  display: inline-block;
  max-width: 100%;
  padding: 0;
  background: transparent;
  color: #ffffff;
  font-family: 'Netflix Sans', 'Helvetica Neue', system-ui, -apple-system, sans-serif;
  font-size: clamp(18px, 2.5vw, 34px);
  font-weight: 600;
  line-height: 1.35;
  paint-order: stroke fill;
  -webkit-text-stroke: 1px rgba(0, 0, 0, 0.85);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
  overflow-wrap: anywhere;
}

.cue-box[hidden] {
  display: none;
}

.cue-line {
  margin: 0;
}

.cue-line + .cue-line {
  margin-top: 2px;
}

.speaker {
  color: #f5c518;
  font-weight: 700;
  margin-right: 6px;
}
`;

export function selectOverlayLines(snapshot: PracticeSnapshot): TranscriptLine[] {
  const {
    settings,
    currentFragment,
    displayLines,
    activeDisplayLines,
    isRevealed,
    isPaused,
  } = snapshot;

  if (settings.mode === 'off' || !settings.showOverlay) {
    return [];
  }

  if (settings.mode === 'watch') {
    return activeDisplayLines;
  }

  // Practice mode
  if (settings.hideText) {
    if (!isRevealed) {
      return [];
    }
    return activeDisplayLines.length > 0 ? activeDisplayLines : currentFragment ? displayLines : [];
  }

  if (activeDisplayLines.length > 0) {
    return activeDisplayLines;
  }
  return isPaused && currentFragment ? displayLines : [];
}

export function shouldShowOverlay(snapshot: PracticeSnapshot): boolean {
  return selectOverlayLines(snapshot).length > 0;
}

function hasMultipleSpeakers(lines: readonly TranscriptLine[]): boolean {
  if (lines.length < 2) {
    return false;
  }
  const speakers = new Set<string>();
  for (const line of lines) {
    if (line.speaker && line.speaker.trim()) {
      speakers.add(line.speaker.trim().toLowerCase());
    }
  }
  return speakers.size >= 2;
}

export class NetflixSubtitleOverlay {
  private readonly host: HTMLDivElement;
  private readonly cueBox: HTMLDivElement;
  private lastSignature = '';

  private readonly handleFullscreenChange = (): void => {
    this.ensureMounted();
  };

  constructor() {
    this.host = document.createElement('div');
    this.host.id = OVERLAY_HOST_ID;

    const shadow = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;

    this.cueBox = document.createElement('div');
    this.cueBox.className = 'cue-box';
    this.cueBox.hidden = true;

    shadow.appendChild(style);
    shadow.appendChild(this.cueBox);

    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
  }

  render(snapshot: PracticeSnapshot): void {
    const lines = selectOverlayLines(snapshot);
    if (lines.length === 0) {
      if (!this.cueBox.hidden) {
        this.cueBox.hidden = true;
        this.cueBox.textContent = '';
        this.lastSignature = '';
      }
      return;
    }

    this.ensureMounted();

    const showSpeaker = snapshot.settings.showSpeaker;
    const prefixDash = !showSpeaker && hasMultipleSpeakers(lines);

    const signature = lines
      .map(
        (line) =>
          `${showSpeaker ? (line.speaker ?? '') : ''}:${prefixDash ? '-' : ''}:${line.text}`,
      )
      .join('\n');

    if (signature === this.lastSignature && !this.cueBox.hidden) {
      return;
    }
    this.lastSignature = signature;

    this.cueBox.textContent = '';
    for (const line of lines) {
      const lineEl = document.createElement('p');
      lineEl.className = 'cue-line';
      if (showSpeaker && line.speaker) {
        const speakerEl = document.createElement('span');
        speakerEl.className = 'speaker';
        speakerEl.textContent = `${line.speaker}:`;
        lineEl.appendChild(speakerEl);
      }
      const needsDash = prefixDash && !/^[-–—]\s/.test(line.text);
      lineEl.appendChild(document.createTextNode(needsDash ? `- ${line.text}` : line.text));
      this.cueBox.appendChild(lineEl);
    }

    this.cueBox.hidden = false;
  }

  dispose(): void {
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    this.host.remove();
    this.lastSignature = '';
  }

  private resolveMountTarget(): Element | null {
    return (
      document.fullscreenElement ??
      document.querySelector('.watch-video') ??
      document.querySelector('[data-uia="watch-video"]') ??
      document.querySelector('video')?.parentElement ??
      document.body
    );
  }

  private ensureMounted(): void {
    const target = this.resolveMountTarget();
    if (!target) {
      return;
    }
    if (this.host.parentElement !== target) {
      if (target instanceof HTMLElement && getComputedStyle(target).position === 'static') {
        target.style.position = 'relative';
      }
      target.appendChild(this.host);
    }
  }
}
