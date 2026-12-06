// Player avatars. A player's avatar is a short string:
//   'a:<id>'   one of the preset avatars below (an emoji on a coloured disc), or
//   'https://…' a photo (Cloudinary upload or Google profile picture).
// Photos are never sent in public rooms: the server swaps them for a preset.
// Flutter mirrors this file in mobile/lib/engine/avatars.dart (parity fixture 'avatar').

export interface AvatarPreset {
  id: string;
  emoji: string;
  /** Disc colour behind the emoji. */
  bg: string;
}

export const AVATARS: AvatarPreset[] = [
  { id: 'fox', emoji: '🦊', bg: '#FDBA74' },
  { id: 'lion', emoji: '🦁', bg: '#FDE68A' },
  { id: 'panda', emoji: '🐼', bg: '#E5E7EB' },
  { id: 'frog', emoji: '🐸', bg: '#BBF7D0' },
  { id: 'octopus', emoji: '🐙', bg: '#FBCFE8' },
  { id: 'unicorn', emoji: '🦄', bg: '#E9D5FF' },
  { id: 'cat', emoji: '🐱', bg: '#FED7AA' },
  { id: 'dog', emoji: '🐶', bg: '#D6D3D1' },
  { id: 'monkey', emoji: '🐵', bg: '#FCD34D' },
  { id: 'owl', emoji: '🦉', bg: '#C7D2FE' },
  { id: 'penguin', emoji: '🐧', bg: '#BAE6FD' },
  { id: 'tiger', emoji: '🐯', bg: '#FCA5A5' },
  { id: 'koala', emoji: '🐨', bg: '#CBD5E1' },
  { id: 'chick', emoji: '🐥', bg: '#FEF08A' },
  { id: 'bear', emoji: '🐻', bg: '#E7C9A9' },
  { id: 'rabbit', emoji: '🐰', bg: '#FECDD3' },
  { id: 'alien', emoji: '👽', bg: '#A7F3D0' },
  { id: 'robot', emoji: '🤖', bg: '#A5F3FC' },
  { id: 'ghost', emoji: '👻', bg: '#DDD6FE' },
  { id: 'dragon', emoji: '🐲', bg: '#86EFAC' },
  { id: 'shark', emoji: '🦈', bg: '#93C5FD' },
  { id: 'butterfly', emoji: '🦋', bg: '#BFDBFE' },
  { id: 'cool', emoji: '😎', bg: '#FDE047' },
  { id: 'party', emoji: '🥳', bg: '#F9A8D4' },
];

const BY_ID = new Map(AVATARS.map((a) => [a.id, a]));

export const isPhotoAvatar = (ref: unknown): ref is string => typeof ref === 'string' && ref.startsWith('https://');

/** The preset for an 'a:<id>' ref, or null (photos and unknown ids). */
export function avatarPreset(ref: unknown): AvatarPreset | null {
  return typeof ref === 'string' && ref.startsWith('a:') ? BY_ID.get(ref.slice(2)) ?? null : null;
}

/** A stable preset for someone who didn't pick one (FNV-1a hash of e.g. the player id). */
export function defaultAvatar(seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `a:${AVATARS[h % AVATARS.length].id}`;
}
