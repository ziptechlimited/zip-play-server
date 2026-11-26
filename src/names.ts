// Nickname rules. A small blocklist now; a proper filter comes with public rooms.
const BLOCKED = ['fuck', 'shit', 'bitch', 'cunt', 'nigger', 'nigga', 'fag', 'whore', 'slut', 'dick', 'pussy', 'rape', 'nazi'];

export function cleanName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (name.length < 1 || name.length > 20) return null;
  if (!/^[\p{L}\p{N} .'_-]+$/u.test(name)) return null;
  const squashed = name.toLowerCase().replace(/[^a-z]/g, '');
  if (BLOCKED.some((w) => squashed.includes(w))) return null;
  return name;
}
