// Small synthesized interface sounds (Web Audio, no asset files). One AudioContext, made on the first click or key.

export type UiSound = 'tab' | 'open' | 'select' | 'toggle' | 'back';
export type SoundStyle = 'pearl' | 'glass' | 'wood' | 'soft' | 'deep';

/** lp: brightness. body / glint: low and high layers. len: ring. tick / tickF: contact level and pitch. */
const BASE = { lp: 3200, body: 0.28, ratio: 2.76, glint: 0.12, extra: 0, len: 1, tick: 1, tickF: 1, pitch: 1 };
const STYLES: Record<SoundStyle, typeof BASE> = {
  pearl: BASE,
  glass: { ...BASE, lp: 9000, body: 0.12, glint: 0.26, extra: 0.08, len: 1.4 },
  wood: { ...BASE, lp: 2400, ratio: 3.93, glint: 0.22, len: 0.8, tick: 1.3, tickF: 0.55 },
  soft: { ...BASE, tick: 0.3, tickF: 0.75 },
  deep: { ...BASE, pitch: 0.667, body: 0.45, lp: 2600, tickF: 0.7, len: 1.15 }
};
let voice = BASE;
let currentStyle: () => SoundStyle = () => 'pearl';
let warmth: BiquadFilterNode | null = null;

const MASTER = 0.065; // lower notes sound quieter, so a touch more level
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let isEnabled: () => boolean = () => true;

function unlock(): void {
  try {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      master = ctx.createGain();
      master.gain.value = MASTER;
      warmth = ctx.createBiquadFilter(); // rolls off the bright edge
      warmth.type = 'lowpass';
      warmth.frequency.value = 3200;
      master.connect(warmth).connect(ctx.destination);
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  } catch {
    ctx = null; // unsupported: every sound is a no-op
  }
}

/** Fade in and out exponentially, so a cue never clicks. */
function envelope(at: number, length: number, peak: number): GainNode {
  const gain = ctx!.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.005); // quick but click-free
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  gain.connect(master!);
  return gain;
}

function tone(from: number, to: number, length: number, delay = 0, peak = 1): void {
  const at = ctx!.currentTime + delay;
  const osc = ctx!.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(from, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + length);
  osc.connect(envelope(at, length, peak));
  osc.start(at);
  osc.stop(at + length + 0.01);
}

// Pearl's voice: a tiny tactile tick, then a smooth glassy bead of tone with a droplet-like upward bend and a
// brief shimmer above it. All notes come from one pentatonic scale (D E F# A B), so any two cues sound related.

/** The soft "contact" of the press: a few milliseconds of filtered noise. */
function tick(delay = 0, peak = 0.3, freq = 1800): void {
  if (!noise) {
    noise = ctx!.createBuffer(1, Math.ceil(ctx!.sampleRate * 0.03), ctx!.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const at = ctx!.currentTime + delay;
  const source = ctx!.createBufferSource();
  const filter = ctx!.createBiquadFilter();
  source.buffer = noise;
  filter.type = 'bandpass';
  filter.frequency.value = freq * voice.tickF;
  filter.Q.value = 2;
  source.connect(filter).connect(envelope(at, 0.018, peak * voice.tick));
  source.start(at);
  source.stop(at + 0.025);
}

/** One pearl: the note slides up into pitch, with a low body and a short off-octave glint. */
function pearl(note: number, length: number, delay = 0, peak = 1, bend = 0.86): void {
  const n = note * voice.pitch;
  const l = length * voice.len;
  tone(n * bend, n, l, delay, peak);
  tone(n / 2, n / 2, l * 0.8, delay, peak * voice.body);
  tone(n * voice.ratio, n * voice.ratio, l * 0.45, delay, peak * voice.glint);
  if (voice.extra) tone(n * 5.4, n * 5.4, l * 0.35, delay, peak * voice.extra);
}

const SOUNDS: Record<UiSound, (on: boolean) => void> = {
  tab: () => {
    tick(0, 0.35);
    pearl(587, 0.06, 0.004, 0.8); // D5
  },
  open: () => {
    tick(0, 0.22);
    pearl(587, 0.075, 0, 0.9); // D5
    pearl(880, 0.06, 0.028, 0.75); // A5
  },
  select: () => {
    tick(0, 0.45, 2200);
    pearl(740, 0.05, 0.003, 0.75, 0.94); // F#5
  },
  toggle: (on) => {
    tick(0, 0.3);
    pearl(on ? 587 : 740, 0.045, 0, 0.8);
    pearl(on ? 880 : 494, 0.05, 0.036, 0.8);
  },
  back: () => {
    tick(0, 0.25, 1200);
    pearl(370, 0.075, 0.003, 0.95, 1.3); // F#4, sliding down into place
  }
};

export function playUiSound(type: UiSound, on = true): void {
  if (!isEnabled() || !ctx || ctx.state !== 'running') return;
  try {
    voice = STYLES[currentStyle()] ?? BASE;
    warmth!.frequency.value = voice.lp;
    SOUNDS[type](on);
  } catch {
    // Audio is decoration: never let it break the UI.
  }
}

// First matching rule wins, so the specific controls come before the cards that contain them.
const CLICK_CUES: ReadonlyArray<[string, UiSound]> = [
  ['#category-tabs .tab', 'tab'],
  [
    '#btn-clear-search, .modal-close, #close-modal-btn, #btn-dismiss-vpn-notice, #btn-remind-later, #detail-back-btn, #btn-back, #btn-return-episodes',
    'back'
  ],
  [
    '.card-fav-btn, .episode-watch-toggle, .episode-card, .stream-item, .season-pill, #btn-embed-next-source, #btn-prev-ep, #btn-next-ep',
    'select'
  ],
  ['.media-card, #btn-updates, #settings-manage-sources, #btn-shield, #hero-banner button', 'open']
];

/** During playback only the player's own controls make a sound. */
function allowedHere(target: Element): boolean {
  return !document.body.classList.contains('playing-mode') || target.closest('#player-overlay') !== null;
}

/** Hooks every cue up with a few document listeners, so no screen needs its own wiring. */
export function initUiAudio(enabled: () => boolean, style: () => SoundStyle): void {
  isEnabled = enabled;
  currentStyle = style;
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);

  // Capture phase: judged before a handler re-renders or starts playback. Keyboard / D-pad confirm also clicks.
  document.addEventListener(
    'click',
    (e) => {
      unlock();
      const target = e.target as Element | null;
      if (!target?.closest || !allowedHere(target)) return;
      const cue = CLICK_CUES.find(([selector]) => target.closest(selector));
      if (cue) playUiSound(cue[1]);
    },
    true
  );

  // Bubble phase: the setting has been saved by now, so turning "UI Sound Effects" on is heard.
  document.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (!allowedHere(input)) return;
    if (input.type === 'checkbox') playUiSound('toggle', input.checked);
    else if (input.name === 'settings-sound-style') playUiSound('open'); // preview the chosen set
    else if (input.type === 'radio' || input.tagName === 'SELECT') playUiSound('select');
  });

  // Escape closing a dialog.
  document.addEventListener('cancel', () => playUiSound('back'), true);
}