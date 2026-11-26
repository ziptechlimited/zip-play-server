// Question decks: Truth or Dare, Never Have I Ever, Would You Rather,
// Hot Seat, Finish the Verse. Cards are split into piles by `kind`
// ("truth", "dare", or "default") and each pile is shuffled separately.
import { randInt, shuffle } from './rng';

export interface Pile {
  order: string[];
  cursor: number;
}

export interface DeckState {
  game: string;
  players: string[];
  turn: number;
  piles: Record<string, Pile>;
  currentCardId: string | null;
  currentKind: string | null;
  revealed: boolean;
  drawn: number;
  rng: number;
}

export type DeckAction =
  | { type: 'draw'; kind?: string | null }
  | { type: 'reveal' }
  | { type: 'nextTurn' }
  | { type: 'setPlayers'; players: string[] };

export interface DeckInit {
  game: string;
  cards: { id: string; kind?: string | null }[];
  players: string[];
  seed: number;
}

export const DEFAULT_KIND = 'default';

export function initDeck(init: DeckInit): DeckState {
  const byKind: Record<string, string[]> = {};
  for (const c of init.cards) {
    const k = c.kind ?? DEFAULT_KIND;
    (byKind[k] ??= []).push(c.id);
  }
  let rng = init.seed >>> 0;
  const piles: Record<string, Pile> = {};
  for (const k of Object.keys(byKind).sort()) {
    const r = shuffle(byKind[k], rng);
    rng = r.state;
    piles[k] = { order: r.items, cursor: 0 };
  }
  return {
    game: init.game,
    players: init.players,
    turn: 0,
    piles,
    currentCardId: null,
    currentKind: null,
    revealed: false,
    drawn: 0,
    rng,
  };
}

export function deckReducer(s: DeckState, a: DeckAction): DeckState {
  switch (a.type) {
    case 'draw': {
      const kinds = Object.keys(s.piles).sort();
      if (kinds.length === 0) return s;
      let rng = s.rng;
      let kind = a.kind ?? null;
      if (kind === null) {
        if (s.piles[DEFAULT_KIND]) kind = DEFAULT_KIND;
        else {
          const r = randInt(rng, kinds.length);
          rng = r.state;
          kind = kinds[r.value];
        }
      }
      const pile = s.piles[kind];
      if (!pile || pile.order.length === 0) return s;
      let { order, cursor } = pile;
      if (cursor >= order.length) {
        const r = shuffle(order, rng);
        order = r.items;
        rng = r.state;
        cursor = 0;
      }
      return {
        ...s,
        rng,
        piles: { ...s.piles, [kind]: { order, cursor: cursor + 1 } },
        currentCardId: order[cursor],
        currentKind: kind,
        revealed: false,
        drawn: s.drawn + 1,
      };
    }
    case 'reveal':
      return s.currentCardId === null ? s : { ...s, revealed: true };
    case 'nextTurn':
      return {
        ...s,
        turn: s.players.length > 0 ? (s.turn + 1) % s.players.length : 0,
        currentCardId: null,
        currentKind: null,
        revealed: false,
      };
    case 'setPlayers':
      return {
        ...s,
        players: a.players,
        turn: a.players.length > 0 ? Math.min(s.turn, a.players.length - 1) : 0,
      };
  }
}
