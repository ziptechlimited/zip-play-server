// Deterministic PRNG (mulberry32) shared bit-for-bit with the Dart port in
// mobile/lib/engine/rng.dart. Everything random in the engines goes through
// here so the same seed + actions give the same state on every platform.

export interface RngStep {
  value: number; // uint32
  state: number; // uint32
}

export function nextU32(state: number): RngStep {
  const s = (state + 0x6d2b79f5) >>> 0;
  let r = Math.imul(s ^ (s >>> 15), s | 1);
  r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
  return { value: (r ^ (r >>> 14)) >>> 0, state: s };
}

/** Integer in [0, n). */
export function randInt(state: number, n: number): { value: number; state: number } {
  const step = nextU32(state);
  return { value: n > 0 ? step.value % n : 0, state: step.state };
}

/** Fisher–Yates shuffle; returns a new array. */
export function shuffle<T>(items: readonly T[], state: number): { items: T[]; state: number } {
  const out = items.slice();
  let s = state >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    const r = randInt(s, i + 1);
    s = r.state;
    const j = r.value;
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return { items: out, state: s };
}

/** A fresh uint32 seed for starting a game (not deterministic, by design). */
export function newSeed(): number {
  return Math.floor(Math.random() * 0x100000000) >>> 0;
}
