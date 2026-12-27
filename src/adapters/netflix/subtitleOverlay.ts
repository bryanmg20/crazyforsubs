import type { PracticeSnapshot } from '../../domain/models';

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

export function shouldShowOverlay(snapshot: PracticeSnapshot): boolean {
  const { settings, currentFragment, displayLines, isRevealed, isPaused, isFragmentActiveNow } =
    snapshot;

  if (
    settings.mode === 'off' ||
    !settings.showOverlay ||
    !currentFragment ||
    displayLines.length === 0
  ) {
    return false;
  }

  if (settings.mode === 'watch') {
    return isFragmentActiveNow;
  }

  // Practice mode
  if (settings.hideText) {
    return isRevealed;
  }
  return isFragmentActiveNow || isPaused;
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
    const visible = shouldShowOverlay(snapshot);
    if (!visible) {
      if (!this.cueBox.hidden) {
        this.cueBox.hidden = true;
        this.cueBox.textContent = '';
        this.lastSignature = '';
      }
      return;
    }

    this.ensureMounted();

    const signature = snapshot.displayLines
      .map((line) => `${snapshot.settings.showSpeaker ? (line.speaker ?? '') : ''}:${line.text}`)
      .join('\n');

    if (signature === this.lastSignature && !this.cueBox.hidden) {
      return;
    }
    this.lastSignature = signature;

    this.cueBox.textContent = '';
    for (const line of snapshot.displayLines) {
      const lineEl = document.createElement('p');
      lineEl.className = 'cue-line';
      if (snapshot.settings.showSpeaker && line.speaker) {
        const speakerEl = document.createElement('span');
        speakerEl.className = 'speaker';
        speakerEl.textContent = `${line.speaker}:`;
        lineEl.appendChild(speakerEl);
      }
      lineEl.appendChild(document.createTextNode(line.text));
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
