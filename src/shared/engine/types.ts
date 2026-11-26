export type GroupType = 'friends' | 'office' | 'church' | 'campus';
export type Tier = 'clean' | 'regular' | 'afterDark';
export type GroupTag = GroupType | '*';

/** One card in a deck. Only the fields a game needs are set. */
export interface Card {
  id: string;
  tier: Tier;
  groups: GroupTag[];
  text: string;
  /** e.g. "truth" | "dare" for Truth or Dare. */
  kind?: string;
  /** Forbidden Words: words the describer must not say. */
  banned?: string[];
  /** Would You Rather: the two options (text is the shared prompt, often empty). */
  options?: string[];
  /** Finish the Verse: the hidden answer. */
  answer?: string;
}

export interface Deck {
  id: string;
  game: string;
  title: string;
  groups: GroupTag[];
  cards: Card[];
}

export type EngineId = 'timedTeams' | 'deck' | 'toolkit' | 'room';

/** Games with phase <= this are playable in the current build. */
export const CURRENT_PHASE = 4;
export type Mode = 'solo' | 'mirror' | 'party' | 'remote';

export interface GameInfo {
  id: string;
  name: string;
  /** Per-group display name override, e.g. church → "Bible Charades". */
  groupNames?: Partial<Record<GroupType, string>>;
  tagline: string;
  howToPlay: string[];
  kind: 'host' | 'room';
  engine: EngineId | null;
  groups: GroupTag[];
  modes: Mode[];
  phase: number;
  /** Engine-specific settings (see timedTeams / deck). */
  config?: Record<string, unknown>;
}

export interface Session {
  group: GroupType;
  tier: Tier;
  isPublic: boolean;
}

export interface ContentBundle {
  version: number;
  games: GameInfo[];
  decks: Deck[];
}
