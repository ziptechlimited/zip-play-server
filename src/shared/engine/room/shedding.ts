// Shedding card games: be the first to play every card in your hand.
// Match the top card's suit or number; special cards make others pick up,
// miss a turn, or let you call a new suit. Two rule sets share this engine:
//   shapes – Nigerian shapes game (circles, triangles, crosses, squares, stars, 20 wild):
//            1 Hold on · 2 Pick two · 5 Pick three · 8 Suspension · 14 General market · 20 call a shape.
//            When the market runs out, the lowest hand (stars count double) wins.
//   joker  – a standard 52-card pack plus two Jokers:
//            Joker wild (call a suit) · 2 Pick two · 8 Skip · Ace call a suit. The pile is reshuffled when the deck runs out.
// Mobile port: lib/engine/room/shedding.dart.
import { randInt, shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, nextSeat } from './types';

export type SheddingVariant = 'shapes' | 'joker';
/** A card is "suit:number", e.g. "circle:7", "star:4", "whot:20", "heart:12", "joker:0". */
export type CardCode = string;

export const SHAPE_SUITS = ['circle', 'triangle', 'cross', 'square', 'star'] as const;
export const JOKER_SUITS = ['spade', 'heart', 'diamond', 'club'] as const;

export const cardSuit = (c: CardCode) => c.slice(0, c.indexOf(':'));
export const cardNum = (c: CardCode) => Number(c.slice(c.indexOf(':') + 1));

export function buildDeck(variant: SheddingVariant): CardCode[] {
  if (variant === 'shapes') {
    const nums: Record<string, number[]> = {
      circle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
      triangle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
      cross: [1, 2, 3, 5, 7, 10, 11, 13, 14],
      square: [1, 2, 3, 5, 7, 10, 11, 13, 14],
      star: [1, 2, 3, 4, 5, 7, 8],
    };
    const deck = SHAPE_SUITS.flatMap((s) => nums[s].map((n) => `${s}:${n}`));
    for (let i = 0; i < 5; i++) deck.push('whot:20');
    return deck;
  }
  const deck = JOKER_SUITS.flatMap((s) => Array.from({ length: 13 }, (_, i) => `${s}:${i + 1}`));
  deck.push('joker:0', 'joker:0');
  return deck;
}

interface Rules {
  handSize: number;
  /** Wild cards: play on anything, then call a suit. */
  wild: (c: CardCode) => boolean;
  /** Pick-up cards and how many. */
  pick: (c: CardCode) => number;
  skip: (c: CardCode) => boolean;
  /** Play again straight away. */
  again: (c: CardCode) => boolean;
  /** Everyone else draws one. */
  market: (c: CardCode) => boolean;
  suits: readonly string[];
  /** true: when the deck runs out, lowest hand wins; false: reshuffle the pile. */
  countWhenEmpty: boolean;
}

const RULES: Record<SheddingVariant, Rules> = {
  shapes: {
    handSize: 5,
    wild: (c) => cardSuit(c) === 'whot',
    pick: (c) => (cardSuit(c) === 'whot' ? 0 : cardNum(c) === 2 ? 2 : cardNum(c) === 5 ? 3 : 0),
    skip: (c) => cardNum(c) === 8,
    again: (c) => cardNum(c) === 1,
    market: (c) => cardNum(c) === 14,
    suits: SHAPE_SUITS,
    countWhenEmpty: true,
  },
  joker: {
    handSize: 7,
    wild: (c) => cardSuit(c) === 'joker' || cardNum(c) === 1,
    pick: (c) => (cardSuit(c) !== 'joker' && cardNum(c) === 2 ? 2 : 0),
    skip: (c) => cardSuit(c) !== 'joker' && cardNum(c) === 8,
    again: () => false,
    market: () => false,
    suits: JOKER_SUITS,
    countWhenEmpty: false,
  },
};

/** Points left in a hand (shapes: stars count double; joker: face value, Joker 25). */
export function handPoints(variant: SheddingVariant, hand: CardCode[]): number {
  return hand.reduce((sum, c) => {
    if (variant === 'shapes') return sum + (cardSuit(c) === 'star' ? cardNum(c) * 2 : cardNum(c));
    return sum + (cardSuit(c) === 'joker' ? 25 : Math.min(cardNum(c), 10));
  }, 0);
}

export interface SheddingState {
  variant: SheddingVariant;
  phase: 'play' | 'over';
  roster: string[];
  players: string[];
  hands: Record<string, CardCode[]>;
  market: CardCode[];
  /** Played cards; the last one is on top. */
  pile: CardCode[];
  turn: number;
  /** Cards the current player must pick up unless they answer with the same number. */
  pending: { count: number; num: number } | null;
  /** Suit called with a wild card. */
  called: string | null;
  winner: string | null;
  /** Points left in each hand when the game ended (shapes market-out, or for the record). */
  points: Record<string, number> | null;
  /** Games won by each player in this room. */
  wins: Record<string, number>;
  last: { by: string; type: 'play' | 'draw' | 'pick' | 'market' | 'skip'; card?: CardCode; count?: number } | null;
  /** Counts every move, for animations. */
  moves: number;
  games: number;
  rng: number;
}

export type SheddingAction =
  | { type: 'play'; card: CardCode; call?: string }
  | { type: 'draw' }
  | { type: 'rematch' };

const top = (s: SheddingState) => s.pile[s.pile.length - 1];
const current = (s: SheddingState) => s.players[s.turn];

/** Can `card` go on the pile right now? */
export function canPlay(s: Pick<SheddingState, 'variant' | 'pile' | 'pending' | 'called'>, card: CardCode): boolean {
  const r = RULES[s.variant];
  const t = s.pile[s.pile.length - 1];
  if (s.pending) return r.pick(card) > 0 && cardNum(card) === s.pending.num;
  if (r.wild(card)) return true;
  if (s.called) return cardSuit(card) === s.called;
  return cardSuit(card) === cardSuit(t) || cardNum(card) === cardNum(t);
}

/** Take n cards off the market for a player; may reshuffle (joker) or end the game (shapes). */
function drawCards(s: SheddingState, who: string, n: number): SheddingState {
  let market = s.market;
  let pile = s.pile;
  let rng = s.rng;
  const hand = s.hands[who].slice();
  for (let i = 0; i < n; i++) {
    if (!market.length && !RULES[s.variant].countWhenEmpty && pile.length > 1) {
      const r = shuffle(pile.slice(0, -1), rng);
      market = r.items;
      rng = r.state;
      pile = [pile[pile.length - 1]];
    }
    if (!market.length) break;
    hand.push(market[market.length - 1]);
    market = market.slice(0, -1);
  }
  return { ...s, market, pile, rng, hands: { ...s.hands, [who]: hand } };
}

function finish(s: SheddingState, winner: string): SheddingState {
  const points = Object.fromEntries(s.players.map((p) => [p, handPoints(s.variant, s.hands[p])]));
  return { ...s, phase: 'over', winner, points, pending: null, wins: { ...s.wins, [winner]: (s.wins[winner] ?? 0) + 1 } };
}

/** Shapes: the market ran dry, so the smallest hand wins (first in seat order on a tie). */
function marketOut(s: SheddingState): SheddingState {
  let best = s.players[0];
  for (const p of s.players) if (handPoints(s.variant, s.hands[p]) < handPoints(s.variant, s.hands[best])) best = p;
  return finish(s, best);
}

const emptyMarketEnds = (s: SheddingState) => RULES[s.variant].countWhenEmpty && s.market.length === 0;

function deal(variant: SheddingVariant, players: string[], seed: number, wins: Record<string, number>, games: number, roster: string[]): SheddingState {
  const r = RULES[variant];
  const shuffled = shuffle(buildDeck(variant), seed);
  let deck = shuffled.items;
  const hands: Record<string, CardCode[]> = {};
  for (const p of players) {
    hands[p] = deck.slice(0, r.handSize);
    deck = deck.slice(r.handSize);
  }
  // Start the pile with an ordinary card (no wild or action card).
  const idx = deck.findIndex((c) => !r.wild(c) && !r.pick(c) && !r.skip(c) && !r.again(c) && !r.market(c));
  const first = deck[idx];
  deck = deck.filter((_, i) => i !== idx);
  return {
    variant, phase: 'play', roster, players, hands, market: deck, pile: [first], turn: 0, pending: null, called: null,
    winner: null, points: null, wins, last: null, moves: 0, games, rng: shuffled.state,
  };
}

export function sheddingGame(id: string, variant: SheddingVariant): RoomGameDef<SheddingState, SheddingAction> {
  const maxPlayers = 6;
  const def: RoomGameDef<SheddingState, SheddingAction> = {
    id,
    minPlayers: 2,
    participants: (s) => s.players,
    maxPlayers,

    init(ctx: RoomCtx) {
      const roster = ids(ctx.players);
      const order = shuffle(roster.slice(0, maxPlayers), ctx.seed);
      return deal(variant, order.items, order.state, Object.fromEntries(order.items.map((p) => [p, 0])), 1, roster);
    },

    reduce(s, a, by, isHost) {
      if (a.type === 'rematch') {
        if (!isHost || s.phase !== 'over') return s;
        // Seats rotate: whoever sat second starts the next game.
        const seated = s.roster.slice(0, maxPlayers);
        if (seated.length < 2) return s;
        const kept = s.players.filter((p) => seated.includes(p));
        const order = [...kept.slice(1), ...kept.slice(0, 1), ...seated.filter((p) => !kept.includes(p))];
        const wins = Object.fromEntries(order.map((p) => [p, s.wins[p] ?? 0]));
        return deal(variant, order, s.rng, wins, s.games + 1, s.roster);
      }
      if (s.phase !== 'play' || by !== current(s)) return s;
      const r = RULES[s.variant];
      const n = s.players.length;
      if (a.type === 'draw') {
        if (emptyMarketEnds(s)) return marketOut({ ...s, moves: s.moves + 1, last: { by, type: 'draw', count: 0 } });
        const count = s.pending ? s.pending.count : 1;
        const drawn = drawCards(s, by, count);
        const next: SheddingState = {
          ...drawn, pending: null, turn: nextSeat(s.turn, n), moves: s.moves + 1,
          last: { by, type: s.pending ? 'pick' : 'draw', count: drawn.hands[by].length - s.hands[by].length },
        };
        return emptyMarketEnds(next) && next.hands[by].length === s.hands[by].length ? marketOut(next) : next;
      }
      if (a.type === 'play') {
        const hand = s.hands[by];
        const at = hand.indexOf(a.card);
        if (at < 0 || !canPlay(s, a.card)) return s;
        const wild = r.wild(a.card);
        const call = wild ? r.suits.find((x) => x === a.call) : undefined;
        if (wild && !call) return s;
        const left = hand.filter((_, i) => i !== at);
        let next: SheddingState = {
          ...s, hands: { ...s.hands, [by]: left }, pile: [...s.pile, a.card], called: call ?? null, moves: s.moves + 1,
          last: { by, type: 'play', card: a.card },
        };
        if (!left.length) return finish(next, by);
        const pick = r.pick(a.card);
        if (pick) {
          next = { ...next, pending: { count: (s.pending?.count ?? 0) + pick, num: cardNum(a.card) }, turn: nextSeat(s.turn, n) };
        } else if (r.again(a.card)) {
          next = { ...next, pending: null };
        } else if (r.market(a.card)) {
          for (const p of s.players) if (p !== by) next = drawCards(next, p, 1);
          next = { ...next, pending: null, last: { by, type: 'market', card: a.card } };
          if (emptyMarketEnds(next)) return marketOut(next);
        } else if (r.skip(a.card)) {
          next = { ...next, pending: null, turn: nextSeat(nextSeat(s.turn, n), n), last: { by, type: 'skip', card: a.card } };
        } else {
          next = { ...next, pending: null, turn: nextSeat(s.turn, n) };
        }
        return next;
      }
      return s;
    },

    syncPlayers(s, players: RoomPlayer[]) {
      const roster = ids(players);
      const gone = s.players.filter((p) => !roster.includes(p));
      if (!gone.length) return { ...s, roster };
      const wasTurn = current(s);
      const seated = s.players.filter((p) => roster.includes(p));
      // Their cards go back under the market.
      const market = [...gone.flatMap((p) => s.hands[p]), ...s.market];
      const hands = Object.fromEntries(seated.map((p) => [p, s.hands[p]]));
      let next: SheddingState = { ...s, roster, players: seated, hands, market };
      if (s.phase === 'play' && seated.length < 2) return seated.length ? finish(next, seated[0]) : { ...next, phase: 'over', turn: 0 };
      let turn = seated.indexOf(wasTurn);
      if (turn < 0) {
        const after = s.players.slice(s.turn + 1).concat(s.players.slice(0, s.turn)).find((p) => seated.includes(p));
        turn = after ? seated.indexOf(after) : 0;
        next = { ...next, pending: null };
      }
      return { ...next, turn };
    },

    actors: (s) => (s.phase === 'play' ? [current(s)] : []),

    bot(s, me) {
      if (s.phase !== 'play' || current(s) !== me) return null;
      const r = RULES[s.variant];
      const hand = s.hands[me];
      const playable = hand.filter((c) => canPlay(s, c));
      if (!playable.length) return { type: 'draw' };
      const nextCount = s.hands[s.players[nextSeat(s.turn, s.players.length)]].length;
      // Suits we hold most of (ties: rule order).
      const suitCount = (suit: string) => hand.filter((c) => cardSuit(c) === suit).length;
      const favourite = r.suits.reduce((best, x) => (suitCount(x) > suitCount(best) ? x : best), r.suits[0]);
      const score = (c: CardCode) => {
        let v = 0;
        if (r.wild(c)) v -= 40; // keep wilds for emergencies
        if (r.pick(c)) v += nextCount <= 2 ? 60 : 25;
        if (r.skip(c) || r.again(c) || r.market(c)) v += 20;
        v += suitCount(cardSuit(c)) * 3;
        v += s.variant === 'shapes' ? cardNum(c) / 2 : 0; // shed high cards in case the market runs out
        return v;
      };
      let best = playable[0];
      for (const c of playable) if (score(c) > score(best)) best = c;
      return r.wild(best) ? { type: 'play', card: best, call: favourite } : { type: 'play', card: best };
    },

    view(s, me): SheddingView {
      const seated = s.players.includes(me);
      const over = s.phase === 'over';
      return {
        variant: s.variant,
        phase: s.phase,
        players: s.players,
        counts: Object.fromEntries(s.players.map((p) => [p, s.hands[p].length])),
        hand: seated ? s.hands[me] : [],
        playable: seated && s.phase === 'play' && current(s) === me ? s.hands[me].filter((c) => canPlay(s, c)) : [],
        top: top(s),
        pileSize: s.pile.length,
        market: s.market.length,
        turn: s.phase === 'play' ? current(s) : null,
        pending: s.pending,
        called: s.called,
        winner: s.winner,
        points: s.points,
        hands: over ? s.hands : null,
        wins: s.wins,
        last: s.last,
        moves: s.moves,
        games: s.games,
        seated,
        suits: [...RULES[s.variant].suits],
      };
    },
  };
  return def;
}

export const shapes = sheddingGame('shapes', 'shapes');
export const joker = sheddingGame('joker', 'joker');

export interface SheddingView {
  variant: SheddingVariant;
  phase: 'play' | 'over';
  players: string[];
  counts: Record<string, number>;
  hand: CardCode[];
  /** Cards in your hand you may play now. */
  playable: CardCode[];
  top: CardCode;
  pileSize: number;
  market: number;
  turn: string | null;
  pending: { count: number; num: number } | null;
  called: string | null;
  winner: string | null;
  points: Record<string, number> | null;
  /** Everyone's cards, shown once the game is over. */
  hands: Record<string, CardCode[]> | null;
  wins: Record<string, number>;
  last: SheddingState['last'];
  moves: number;
  games: number;
  seated: boolean;
  suits: string[];
}
