// Synthesises ZipPlay's sound effects into content/sounds/*.wav.
// Everything is generated from code (no samples, no licences), and the
// output is deterministic, so re-running only changes files whose recipe
// changed. `npm run sounds`, then `npm run sync` copies them to the apps.
//
// The ids here must match SOUND_IDS in src/shared/engine/sounds.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOUND_IDS, type SoundId } from '../src/shared/engine/sounds';

const SR = 32_000;
type Buf = Float32Array;
type Curve = number | ((t: number) => number);
const at = (c: Curve, t: number) => (typeof c === 'number' ? c : c(t));
const buf = (sec: number): Buf => new Float32Array(Math.ceil(sec * SR));
const semis = (f: number, n: number) => f * 2 ** (n / 12);
const NOTE = { G3: 196, C4: 261.63, E4: 329.63, G4: 392, Bb4: 466.16, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5, G6: 1567.98, A6: 1760 };

// ── Building blocks ────────────────────────────────────────────────────────

/** Band-limited oscillator (additive), with a pitch curve over time. */
function osc(sec: number, freq: Curve, wave: 'sine' | 'square' | 'saw' | 'tri' = 'sine'): Buf {
  const out = buf(sec);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const f = at(freq, i / SR);
    phase += (2 * Math.PI * f) / SR;
    if (wave === 'sine') {
      out[i] = Math.sin(phase);
      continue;
    }
    let v = 0;
    const max = Math.floor((SR * 0.45) / f);
    for (let k = 1; k <= max; k++) {
      if (wave === 'saw') v += Math.sin(k * phase) / k;
      else if (k % 2 === 1) v += wave === 'square' ? Math.sin(k * phase) / k : (((k - 1) / 2) % 2 ? -1 : 1) * Math.sin(k * phase) / (k * k);
    }
    out[i] = wave === 'saw' ? v * 0.6 : wave === 'square' ? v * 0.8 : v * 0.8;
  }
  return out;
}

let seed = 0x2f6b1d3;
function noise(sec: number): Buf {
  const out = buf(sec);
  for (let i = 0; i < out.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    out[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
  }
  return out;
}

/** Piecewise-linear envelope: [[time, level], ...]. */
function env(b: Buf, points: [number, number][]): Buf {
  let j = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / SR;
    while (j < points.length - 2 && t > points[j + 1][0]) j++;
    const [t0, v0] = points[j];
    const [t1, v1] = points[Math.min(j + 1, points.length - 1)];
    const v = t <= t0 ? v0 : t >= t1 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    b[i] *= v;
  }
  return b;
}

/** Instant attack (a few ms) then exponential decay with time constant tau. */
function decay(b: Buf, tau: number, attack = 0.002): Buf {
  for (let i = 0; i < b.length; i++) {
    const t = i / SR;
    b[i] *= Math.min(1, t / attack) * Math.exp(-t / tau);
  }
  return b;
}

/** RBJ biquad with a cutoff that can move over time. */
function filter(b: Buf, type: 'lp' | 'hp' | 'bp', cutoff: Curve, q = 0.707): Buf {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  let b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  for (let i = 0; i < b.length; i++) {
    if (i % 16 === 0) {
      const f = Math.min(at(cutoff, i / SR), SR * 0.45);
      const w = (2 * Math.PI * f) / SR, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
      if (type === 'lp') [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
      else if (type === 'hp') [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
      else [b0, b1, b2] = [alpha, 0, -alpha];
      [b0, b1, b2, a1, a2] = [b0 / a0, b1 / a0, b2 / a0, (-2 * cos) / a0, (1 - alpha) / a0];
    }
    const x = b[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    b[i] = y;
  }
  return b;
}

const drive = (b: Buf, amount: number) => b.map((v) => Math.tanh(v * amount) / Math.tanh(amount));
const gain = (b: Buf, g: number) => b.map((v) => v * g);

/** Adds src into dst starting at `start` seconds. */
function mix(dst: Buf, src: Buf, start = 0, g = 1): Buf {
  const o = Math.round(start * SR);
  for (let i = 0; i < src.length && o + i < dst.length; i++) dst[o + i] += src[i] * g;
  return dst;
}

/** Small Schroeder reverb for a bit of room and sparkle. */
function reverb(b: Buf, wet = 0.2, size = 1): Buf {
  const combs = [1116, 1188, 1277, 1356].map((d) => ({ d: Math.round(d * size * (SR / 44100)), buf: new Float32Array(Math.round(d * size * (SR / 44100))), i: 0 }));
  const aps = [556, 441].map((d) => ({ d: Math.round(d * (SR / 44100)), buf: new Float32Array(Math.round(d * (SR / 44100))), i: 0 }));
  const out = new Float32Array(b.length);
  for (let n = 0; n < b.length; n++) {
    let s = 0;
    for (const c of combs) {
      const y = c.buf[c.i];
      c.buf[c.i] = b[n] + y * 0.78;
      c.i = (c.i + 1) % c.d;
      s += y;
    }
    s /= combs.length;
    for (const a of aps) {
      const y = a.buf[a.i];
      a.buf[a.i] = s + y * 0.5;
      a.i = (a.i + 1) % a.d;
      s = y - s * 0.5;
    }
    out[n] = b[n] * (1 - wet) + s * wet * 2;
  }
  return out;
}

/** A struck bell / glockenspiel note. */
function bell(f: number, sec: number, tau = 0.45): Buf {
  const out = buf(sec);
  for (const [ratio, amp] of [[1, 1], [2, 0.45], [3, 0.2], [4.2, 0.1], [5.4, 0.05]] as const) {
    mix(out, decay(osc(sec, f * ratio), tau / Math.sqrt(ratio)), 0, amp);
  }
  return out;
}

/** A brassy synth note: saw voices through a lowpass that opens on attack. */
function brass(freqs: number[], sec: number, opts: { vibratoFrom?: number; bright?: number } = {}): Buf {
  const out = buf(sec);
  const bright = opts.bright ?? 3200;
  for (const f of freqs) {
    for (const det of [-0.12, 0.12]) {
      const pitch = (t: number) => semis(f, det) * (1 + (opts.vibratoFrom !== undefined && t > opts.vibratoFrom ? 0.006 * Math.sin(2 * Math.PI * 5.5 * t) : 0));
      mix(out, osc(sec, pitch, 'saw'), 0, 1 / freqs.length);
    }
  }
  filter(out, 'lp', (t) => (t < 0.06 ? 500 + (bright - 500) * (t / 0.06) : bright * 0.75), 1.2);
  return env(out, [[0, 0], [0.02, 1], [0.1, 0.85], [Math.max(0.11, sec - 0.12), 0.8], [sec, 0]]);
}

/** Snare-ish hit for the drumroll. */
const snare = (g: number) => mix(gain(decay(filter(noise(0.12), 'bp', 2200, 0.8), 0.035), g), gain(decay(osc(0.12, 190, 'tri'), 0.03), g * 0.6));
/** Crash cymbal. */
const crash = (sec: number) => decay(filter(mix(filter(noise(sec), 'hp', 5000), filter(noise(sec), 'bp', 3500, 0.6), 0, 0.5), 'hp', 2500), sec / 3.5, 0.003);
/** Kick drum. */
const kick = () => decay(osc(0.4, (t) => 45 + 90 * Math.exp(-t / 0.04)), 0.18, 0.001);

// ── The sounds ─────────────────────────────────────────────────────────────

const recipes: Record<SoundId, () => Buf> = {
  // Game-show "wrong answer" buzzer: harsh, buzzy, unmistakable.
  buzzer: () => {
    const sec = 0.9;
    const b = mix(mix(osc(sec, 152, 'square'), osc(sec, 158, 'saw'), 0, 0.9), osc(sec, 76, 'square'), 0, 0.5);
    for (let i = 0; i < b.length; i++) b[i] *= 1 - 0.18 * (0.5 + 0.5 * Math.sin((2 * Math.PI * 28 * i) / SR));
    return env(drive(filter(b, 'lp', 3400), 2.6), [[0, 0], [0.008, 1], [0.8, 0.95], [sec, 0]]);
  },

  // Party air horn: "BAP – BAAAAP" when the time runs out.
  timeUp: () => {
    const blast = (sec: number) => {
      const b = buf(sec);
      for (const f of [NOTE.G4, NOTE.Bb4, NOTE.D5]) {
        mix(b, osc(sec, (t) => f * (t < 0.06 ? 0.86 + 0.14 * (t / 0.06) : 1 + 0.004 * Math.sin(2 * Math.PI * 6 * t)), 'saw'), 0, 0.4);
      }
      return env(drive(filter(b, 'lp', 4200, 1.4), 3), [[0, 0], [0.015, 1], [sec - 0.06, 0.92], [sec, 0]]);
    };
    const out = buf(1.35);
    mix(out, blast(0.32));
    mix(out, blast(0.85), 0.42);
    return reverb(out, 0.12);
  },

  // Bright "ding-ding!" for a correct answer.
  correct: () => reverb(mix(mix(buf(1.0), bell(NOTE.E6, 0.9)), bell(NOTE.A6, 0.85), 0.1, 0.9), 0.22),

  // Sad trombone "wah-wah-waaah" for a foul or wrong answer.
  wrong: () => {
    const out = buf(1.0);
    const notes: [number, number, number][] = [[311.13, 0, 0.2], [293.66, 0.22, 0.2], [277.18, 0.44, 0.5]];
    for (const [f, start, sec] of notes) {
      const last = start > 0.4;
      const n = osc(sec, (t) => f * (last && t > 0.12 ? 1 + 0.02 * Math.sin(2 * Math.PI * 6 * t) : 1), 'saw');
      filter(n, 'lp', (t) => 500 + 1400 * Math.sin(Math.PI * Math.min(1, t / (last ? 0.25 : sec))), 2.5);
      mix(out, env(n, [[0, 0], [0.025, 1], [sec - 0.05, 0.9], [sec, 0]]), start, 0.9);
    }
    return reverb(out, 0.15);
  },

  // Quick downward swoosh for "pass" / skip.
  pass: () => {
    const sec = 0.32;
    const w = env(filter(noise(sec), 'bp', (t) => 3200 * Math.exp(-t * 6) + 500, 1.5), [[0, 0], [0.03, 1], [0.2, 0.5], [sec, 0]]);
    return mix(gain(w, 0.7), decay(osc(0.15, (t) => 560 - 900 * t, 'tri'), 0.05), 0, 0.5);
  },

  // Woodblock tick for the last seconds of a countdown.
  tick: () => mix(mix(decay(osc(0.07, 1900), 0.016, 0.0005), decay(osc(0.07, 3150), 0.008, 0.0005), 0, 0.5), decay(filter(noise(0.07), 'hp', 3000), 0.003, 0.0003), 0, 0.3),

  // "Ready, go!": rising arpeggio with a whoosh underneath.
  start: () => {
    const out = buf(1.0);
    mix(out, env(filter(noise(0.35), 'bp', (t) => 400 + 9000 * t, 1.2), [[0, 0], [0.25, 0.6], [0.35, 0]]), 0, 0.5);
    [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6].forEach((f, i) => {
      const last = i === 3;
      const sec = last ? 0.7 : 0.18;
      const n = filter(mix(osc(sec, f, 'square'), osc(sec, f * 2, 'sine'), 0, 0.3), 'lp', (t) => 900 + 5000 * Math.exp(-t / 0.05));
      mix(out, decay(n, last ? 0.25 : 0.07), 0.07 * i, 0.55);
    });
    return reverb(out, 0.22);
  },

  // Card flick when a new card is drawn.
  card: () => {
    const sec = 0.18;
    const w = env(filter(noise(sec), 'bp', (t) => 1500 + 30000 * t, 1.1), [[0, 0], [0.012, 1], [0.06, 0.45], [sec, 0]]);
    return mix(w, decay(filter(noise(0.01), 'hp', 4000), 0.002), 0, 0.6);
  },

  // Ratchet click while the spinner turns.
  spin: () => mix(decay(filter(noise(0.03), 'hp', 2500), 0.004, 0.0003), decay(osc(0.03, 2600), 0.005, 0.0003), 0, 0.5),

  // Brass "ta-da!" (spinner result, team split).
  tada: () => {
    const out = buf(1.5);
    mix(out, brass([NOTE.G4], 0.1), 0, 0.8);
    mix(out, brass([NOTE.G4], 0.1), 0.12, 0.8);
    mix(out, brass([NOTE.C4, NOTE.C5, NOTE.E5, NOTE.G5], 1.05, { vibratoFrom: 0.3, bright: 3600 }), 0.25, 1);
    mix(out, crash(1.1), 0.25, 0.25);
    return reverb(out, 0.2);
  },

  // Drumroll that speeds up, then a cymbal crash and boom: big reveals.
  reveal: () => {
    const out = buf(2.2);
    let t = 0, gap = 0.075;
    while (t < 1.0) {
      mix(out, snare(0.5 + 0.5 * (t / 1.0)), t);
      t += gap;
      gap = Math.max(0.032, gap * 0.95);
    }
    mix(out, crash(1.15), 1.05, 0.55);
    mix(out, kick(), 1.05, 1);
    return reverb(out, 0.15);
  },

  // Victory fanfare at the end of a game.
  win: () => {
    const out = buf(2.6);
    [NOTE.G4, NOTE.C5, NOTE.E5, NOTE.G5].forEach((f, i) => mix(out, brass([f], 0.13), 0.13 * i, 0.8));
    mix(out, brass([NOTE.C4, NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6], 1.75, { vibratoFrom: 0.35, bright: 3800 }), 0.55, 1);
    mix(out, crash(1.6), 0.55, 0.3);
    mix(out, kick(), 0.55, 0.8);
    [NOTE.C6, NOTE.E6, NOTE.G6].forEach((f, i) => mix(out, bell(f, 0.8, 0.3), 0.75 + 0.1 * i, 0.25));
    return reverb(out, 0.25);
  },

  // Bubbly "bloop" when someone joins the room.
  join: () => {
    const pop = (f: number) => decay(osc(0.2, (t) => f * (0.45 + 0.55 * Math.min(1, t / 0.045)), 'sine'), 0.07, 0.003);
    return reverb(mix(mix(buf(0.3), pop(900)), pop(1350), 0.07, 0.7), 0.15);
  },

  // Soft pop when you vote or lock in an answer.
  pop: () => mix(decay(osc(0.12, (t) => 620 + 2600 * t), 0.045, 0.002), decay(filter(noise(0.02), 'hp', 3000), 0.003), 0, 0.25),
};

// ── Output ─────────────────────────────────────────────────────────────────

/** How loud each sound should feel (RMS of its loudest 300 ms). Alarms loud, ticks soft. */
const LOUDNESS: Partial<Record<SoundId, number>> = { buzzer: 0.3, timeUp: 0.3, tick: 0.16, spin: 0.12, card: 0.14, pop: 0.16, pass: 0.16 };

/** Loudness-normalise, soft-limit peaks above -1 dBFS, and fade the ends to avoid clicks. */
function finish(b: Buf, target: number): Buf {
  const win = Math.min(b.length, Math.round(0.3 * SR));
  let loudest = 0;
  for (let s = 0; s + win <= b.length; s += Math.round(0.01 * SR)) {
    let sum = 0;
    for (let i = s; i < s + win; i++) sum += b[i] * b[i];
    loudest = Math.max(loudest, Math.sqrt(sum / win));
  }
  const g = loudest > 0 ? target / loudest : 1;
  const fade = Math.round(0.003 * SR);
  return b.map((v, i) => {
    let x = v * g;
    const a = Math.abs(x);
    if (a > 0.85) x = Math.sign(x) * (0.85 + 0.12 * Math.tanh((a - 0.85) / 0.12));
    return x * Math.min(1, i / fade, (b.length - 1 - i) / fade);
  });
}

function wav(b: Buf): Buffer {
  const data = Buffer.alloc(b.length * 2);
  b.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'content', 'sounds');
mkdirSync(outDir, { recursive: true });
let total = 0;
for (const id of SOUND_IDS) {
  seed = 0x2f6b1d3; // each sound's noise is independent of the others
  const b = finish(recipes[id](), LOUDNESS[id] ?? 0.22);
  if (b.some((v) => !Number.isFinite(v))) throw new Error(`${id}: produced NaN`);
  const file = wav(b);
  total += file.length;
  writeFileSync(join(outDir, `${id}.wav`), file);
  console.log(`${id.padEnd(8)} ${(b.length / SR).toFixed(2)}s  ${(file.length / 1024).toFixed(0)} KB`);
}
console.log(`${SOUND_IDS.length} sounds, ${(total / 1024).toFixed(0)} KB total`);
