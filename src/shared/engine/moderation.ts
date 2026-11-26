// Profanity masking for free text (clues, statements, questions, answers) in
// Clean rooms: Office, Church, public rooms, or any room set to Clean.
// Ported to mobile/lib/engine/moderation.dart (checked by fixtures) so Local
// Play rooms filter the same way.

/** Matched anywhere inside a word (no innocent words contain these). */
const ANYWHERE = ['fuck', 'cunt', 'nigg', 'fagg', 'motherf', 'asshole', 'bullshit', 'dickhead', 'jackass', 'dumbass', 'bitch', 'whore', 'pussy', 'slut', 'shit', 'porn'];

/** Matched as a whole word, optionally with -s/-es/-ed/-ing/-er/-y. */
const WHOLE = ['ass', 'arse', 'dick', 'cock', 'tits', 'boobs', 'sex', 'sexy', 'nude', 'nudes', 'rape', 'rapist', 'raped', 'piss', 'bastard', 'damn', 'crap', 'wank', 'wanker', 'fag', 'twat', 'prick', 'horny', 'retard', 'retarded', 'thot'];

/** Innocent words that happen to contain a blocked one. */
const ALLOW = ['scunthorpe', 'shiitake', 'shitake', 'matsushita', 'penistone', 'cockburn'];

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };
const SUFFIXES = ['', 's', 'es', 'ed', 'ing', 'er', 'ers', 'y'];

/** Lowercase, undo common letter swaps, squeeze repeats ("shiiit" → "shit"). */
export function normalizeWord(word: string): string {
  let out = '';
  for (const ch of word.toLowerCase()) {
    const c = LEET[ch] ?? ch;
    if (!/[a-z]/.test(c)) continue;
    if (out.length > 0 && out[out.length - 1] === c && out.length >= 2 && out[out.length - 2] === c) continue;
    out += c;
  }
  return out;
}

const squeeze = (w: string) => w.replace(/(.)\1+/g, '$1');

export function isBlockedWord(word: string): boolean {
  const n = normalizeWord(word);
  if (!n || ALLOW.includes(n) || ALLOW.includes(squeeze(n))) return false;
  for (const form of [n, squeeze(n)]) {
    if (ANYWHERE.some((bad) => form.includes(bad))) return true;
    if (WHOLE.some((bad) => SUFFIXES.some((s) => form === bad + s))) return true;
  }
  return false;
}

/** Replace blocked words with asterisks, keeping everything else exactly. */
export function maskText(text: string): string {
  return text.replace(/[\p{L}\p{N}@$!]+/gu, (w) => (isBlockedWord(w) ? '*'.repeat([...w].length) : w));
}

/** Mask every string inside a game action (recursively), e.g. clue text or statements. */
export function maskStrings<T>(value: T): T {
  if (typeof value === 'string') return maskText(value) as T;
  if (Array.isArray(value)) return value.map(maskStrings) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === 'type' ? v : maskStrings(v);
    return out as T;
  }
  return value;
}
