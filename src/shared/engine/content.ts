import type { Card, Deck, GameInfo, GroupType, Session, Tier } from './types';

export const GROUPS: GroupType[] = ['friends', 'office', 'church', 'campus'];
export const TIERS: Tier[] = ['clean', 'regular', 'afterDark'];

export interface GroupPolicy {
  label: string;
  blurb: string;
  maxTier: Tier;
  defaultTier: Tier;
}

export const GROUP_POLICY: Record<GroupType, GroupPolicy> = {
  friends: { label: 'Friends', blurb: 'Hangouts, house parties, game nights', maxTier: 'afterDark', defaultTier: 'regular' },
  office: { label: 'Office', blurb: 'Team bonding, work-safe fun', maxTier: 'clean', defaultTier: 'clean' },
  church: { label: 'Church', blurb: 'Fellowship, youth groups, faith fun', maxTier: 'clean', defaultTier: 'clean' },
  campus: { label: 'Campus', blurb: 'Hostels, clubs, student hangouts', maxTier: 'afterDark', defaultTier: 'regular' },
};

export const TIER_INFO: Record<Tier, { label: string; blurb: string; ageGate: boolean }> = {
  clean: { label: 'Clean', blurb: 'Safe for everyone', ageGate: false },
  regular: { label: 'Regular', blurb: 'Cheeky, nothing explicit', ageGate: false },
  afterDark: { label: 'After Dark', blurb: 'Adults only (18+)', ageGate: true },
};

const rank = (t: Tier) => TIERS.indexOf(t);

/** Tiers a room of this group may pick. Public rooms are always Clean. */
export function allowedTiers(group: GroupType, isPublic: boolean): Tier[] {
  if (isPublic) return ['clean'];
  return TIERS.filter((t) => rank(t) <= rank(GROUP_POLICY[group].maxTier));
}

/** The tier actually applied: the requested tier, capped by group and public rules. */
export function effectiveTier(session: Session): Tier {
  const allowed = allowedTiers(session.group, session.isPublic);
  const cap = allowed[allowed.length - 1];
  return rank(session.tier) <= rank(cap) ? session.tier : cap;
}

const groupMatch = (groups: readonly string[], group: GroupType) =>
  groups.includes('*') || groups.includes(group);

export function cardAllowed(card: Card, session: Session): boolean {
  return rank(card.tier) <= rank(effectiveTier(session)) && groupMatch(card.groups, session.group);
}

export function deckAllowed(deck: Deck, session: Session): boolean {
  return groupMatch(deck.groups, session.group);
}

export function filterCards(cards: readonly Card[], session: Session): Card[] {
  return cards.filter((c) => cardAllowed(c, session));
}

export function gameAllowed(game: GameInfo, session: Session): boolean {
  return groupMatch(game.groups, session.group);
}

export function gameName(game: GameInfo, group: GroupType): string {
  return game.groupNames?.[group] ?? game.name;
}

/** A pile needs at least this many Regular/After Dark cards before After Dark drops its Clean ones. */
export const SPICY_MIN = 15;

/**
 * After Dark groups want spicy cards, not Clean ones diluting them. In an
 * After Dark session, each pile (cards of one `kind` in one deck) drops its
 * Clean cards when it has at least SPICY_MIN spicier ones. Smaller piles, and
 * Clean-only decks like Charades, keep everything. Order is preserved.
 */
export function focusTier(cards: readonly Card[], session: Session): Card[] {
  if (effectiveTier(session) !== 'afterDark') return [...cards];
  const spicy = new Map<string, number>();
  for (const c of cards) if (c.tier !== 'clean') spicy.set(c.kind ?? '', (spicy.get(c.kind ?? '') ?? 0) + 1);
  return cards.filter((c) => c.tier !== 'clean' || (spicy.get(c.kind ?? '') ?? 0) < SPICY_MIN);
}

/** Decks for a game that this session may use, with cards already filtered. Empty decks are dropped. */
export function decksFor(decks: readonly Deck[], gameId: string, session: Session): Deck[] {
  return decks
    .filter((d) => d.game === gameId && deckAllowed(d, session))
    .map((d) => ({ ...d, cards: focusTier(filterCards(d.cards, session), session) }))
    .filter((d) => d.cards.length > 0);
}
