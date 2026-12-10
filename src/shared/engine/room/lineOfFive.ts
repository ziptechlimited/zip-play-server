// Line of Five: play a card, put a chip on a matching square of the 10×10
// board, and be first to make lines of five in a row. Two-eyed jacks (♦ ♣)
// go anywhere; one-eyed jacks (♥ ♠) take an opponent's chip off. Corners
// are free for everyone. 2–3 players play alone; 4 or 6 play in teams.
// ZipPlay's own board: both packs (no jacks) laid out by a fixed shuffle.
// Mobile port: lib/engine/room/line_of_five.dart.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, nextSeat } from './types';

export const LOF_SUITS = ['S', 'H', 'D', 'C'] as const;
/** Ranks on the board (no jacks): A 2–10 Q K. Cards are rank + suit, e.g. "10H", "QS", "JD". */
export const LOF_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'Q', 'K'] as const;
export const LOF_CORNERS = [0, 9, 90, 99];
const BOARD_SEED = 20261206;

/** The board: 100 squares, '' for the four free corners. Same for every game. */
export const LOF_BOARD: string[] = (() => {
  const cards = LOF_SUITS.flatMap((s) => LOF_RANKS.map((r) => r + s));
  const laid = shuffle([...cards, ...cards], BOARD_SEED).items;
  const board: string[] = [];
  let k = 0;
  for (let i = 0; i < 100; i++) board.push(LOF_CORNERS.includes(i) ? '' : laid[k++]);
  return board;
})();

export const isTwoEyed = (c: string) => c === 'JD' || c === 'JC';
export const isOneEyed = (c: string) => c === 'JH' || c === 'JS';

function fullDeck(): string[] {
  const one = LOF_SUITS.flatMap((s) => [...LOF_RANKS, 'J'].map((r) => r + s));
  return [...one, ...one];
}

export interface LineOfFiveState {
  phase: 'play' | 'over';
  roster: string[];
  players: string[];
  /** Team index per seated player. */
  teamOf: Record<string, number>;
  teams: number;
  /** Lines a team needs to win. */
  need: number;
  /** Chip owner per square: team index, or -1. */
  chips: number[];
  lines: { team: number; cells: number[] }[];
  hands: Record<string, string[]>;
  deck: string[];
  discard: string[];
  turn: number;
  /** A dead card was swapped this turn already. */
  swapped: boolean;
  winner: number | null;
  /** How it ended: 'lines', or 'full' (board full / everyone stuck: most lines, then longest row). */
  ending: 'lines' | 'full' | null;
  /** Passes in a row; two full rounds of passing ends the game. */
  passes: number;
  last: { by: string; card: string; cell: number; removed: boolean } | null;
  moves: number;
  games: number;
  rng: number;
}

export type LineOfFiveAction =
  | { type: 'play'; card: string; cell: number }
  | { type: 'swap'; card: string }
  | { type: 'pass' }
  | { type: 'rematch' };

const handSize = (n: number) => (n <= 2 ? 7 : n <= 4 ? 6 : n <= 6 ? 5 : 4);

function teamsFor(n: number) {
  const teams = n <= 3 ? n : n % 3 === 0 ? 3 : 2;
  return { teams, need: teams === 2 ? 2 : 1 };
}

function deal(players: string[], seed: number, games: number, roster: string[]): LineOfFiveState {
  const { teams, need } = teamsFor(players.length);
  const sh = shuffle(fullDeck(), seed);
  let deck = sh.items;
  const hands: Record<string, string[]> = {};
  const size = handSize(players.length);
  for (const p of players) {
    hands[p] = deck.slice(0, size);
    deck = deck.slice(size);
  }
  return {
    phase: 'play', roster, players, teamOf: Object.fromEntries(players.map((p, i) => [p, i % teams])), teams, need,
    chips: Array(100).fill(-1), lines: [], hands, deck, discard: [], turn: 0, swapped: false, winner: null, ending: null, passes: 0, last: null,
    moves: 0, games, rng: sh.state,
  };
}

const locked = (s: LineOfFiveState, cell: number) => s.lines.some((l) => l.cells.includes(cell));
const ownsCell = (s: LineOfFiveState, team: number, cell: number) => LOF_CORNERS.includes(cell) || s.chips[cell] === team;

/** Squares a card can go on (or, for one-eyed jacks, chips it can remove). */
export function targets(s: LineOfFiveState, player: string, card: string): number[] {
  const team = s.teamOf[player];
  const out: number[] = [];
  for (let i = 0; i < 100; i++) {
    if (LOF_CORNERS.includes(i)) continue;
    if (isOneEyed(card)) {
      if (s.chips[i] >= 0 && s.chips[i] !== team && !locked(s, i)) out.push(i);
    } else if (s.chips[i] < 0 && (isTwoEyed(card) || LOF_BOARD[i] === card)) out.push(i);
  }
  return out;
}

/** A card with both of its squares taken (jacks are never dead). */
const isDead = (s: LineOfFiveState, card: string) => !card.startsWith('J') && targets(s, '', card).length === 0;

const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

/** New lines of five through `cell` for `team`. A new line may share one chip with an old one. */
function newLines(s: LineOfFiveState, team: number, cell: number): number[][] {
  const found: number[][] = [];
  const x = cell % 10;
  const y = Math.floor(cell / 10);
  for (const [dx, dy] of DIRS) {
    const run: number[] = [];
    // Walk back to the start of the run, then forward along it.
    let bx = x;
    let by = y;
    while (bx - dx >= 0 && bx - dx < 10 && by - dy >= 0 && by - dy < 10 && ownsCell(s, team, (by - dy) * 10 + (bx - dx))) {
      bx -= dx;
      by -= dy;
    }
    while (bx >= 0 && bx < 10 && by >= 0 && by < 10 && ownsCell(s, team, by * 10 + bx)) {
      run.push(by * 10 + bx);
      bx += dx;
      by += dy;
    }
    const at = run.indexOf(cell);
    for (let start = Math.max(0, at - 4); start <= at && start + 5 <= run.length; start++) {
      const cells = run.slice(start, start + 5);
      const reuse = s.lines.filter((l) => l.team === team).reduce((n, l) => n + cells.filter((c) => l.cells.includes(c)).length, 0);
      const overlapsNew = found.some((f) => f.filter((c) => cells.includes(c)).length > 1);
      if (reuse <= 1 && !overlapsNew) {
        found.push(cells);
        break;
      }
    }
  }
  return found;
}

const current = (s: LineOfFiveState) => s.players[s.turn];

/** Longest row of a team's chips anywhere on the board (corners count). */
export function longestRun(chips: number[], team: number): number {
  let best = 0;
  const owns = (x: number, y: number) => x >= 0 && x < 10 && y >= 0 && y < 10 && (LOF_CORNERS.includes(y * 10 + x) || chips[y * 10 + x] === team);
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 10; x++) {
      for (const [dx, dy] of DIRS) {
        if (owns(x - dx, y - dy)) continue; // only count from the start of a run
        let n = 0;
        while (owns(x + n * dx, y + n * dy)) n++;
        best = Math.max(best, n);
      }
    }
  }
  return best;
}

/** Nobody can finish: most lines wins, then the longest row; otherwise a draw. */
function endFull(s: LineOfFiveState): LineOfFiveState {
  const teams = [...new Set(s.players.map((p) => s.teamOf[p]))].sort((a, b) => a - b);
  const score = (t: number) => s.lines.filter((l) => l.team === t).length * 100 + longestRun(s.chips, t);
  const best = Math.max(...teams.map(score));
  const top = teams.filter((t) => score(t) === best);
  return { ...s, phase: 'over', winner: top.length === 1 ? top[0] : null, ending: 'full' };
}

const boardFull = (s: LineOfFiveState) => s.chips.every((c, i) => c >= 0 || LOF_CORNERS.includes(i));

/** No card can be played, and no dead card can be swapped. */
function stuck(s: LineOfFiveState, player: string): boolean {
  const hand = s.hands[player];
  return hand.every((c) => targets(s, player, c).length === 0) && (s.swapped || !hand.some((c) => isDead(s, c)));
}

function drawOne(s: LineOfFiveState, who: string, hand: string[]): Pick<LineOfFiveState, 'deck' | 'discard' | 'rng' | 'hands'> {
  let { deck, discard, rng } = s;
  if (!deck.length && discard.length) {
    const r = shuffle(discard, rng);
    deck = r.items;
    rng = r.state;
    discard = [];
  }
  const next = deck.length ? [...hand, deck[deck.length - 1]] : hand;
  return { deck: deck.slice(0, Math.max(0, deck.length - 1)), discard, rng, hands: { ...s.hands, [who]: next } };
}

export const lineOfFive: RoomGameDef<LineOfFiveState, LineOfFiveAction> = {
  id: 'line-of-five',
  minPlayers: 2,
  participants: (s) => s.players,
  maxPlayers: 6,

  init(ctx: RoomCtx) {
    const roster = ids(ctx.players);
    const order = shuffle(roster.slice(0, 6), ctx.seed);
    return deal(order.items, order.state, 1, roster);
  },

  reduce(s, a, by, isHost) {
    if (a.type === 'rematch') {
      if (!isHost || s.phase !== 'over') return s;
      const seated = s.roster.slice(0, 6);
      if (seated.length < 2) return s;
      const kept = s.players.filter((p) => seated.includes(p));
      const order = [...kept.slice(1), ...kept.slice(0, 1), ...seated.filter((p) => !kept.includes(p))];
      return deal(order, s.rng, s.games + 1, s.roster);
    }
    if (s.phase !== 'play' || by !== current(s)) return s;
    const hand = s.hands[by];
    if (a.type === 'pass') {
      // Only when nothing can be played or swapped.
      if (!stuck(s, by)) return s;
      const passed: LineOfFiveState = { ...s, turn: nextSeat(s.turn, s.players.length), swapped: false, moves: s.moves + 1, last: null, passes: s.passes + 1 };
      return passed.passes >= s.players.length * 2 ? endFull(passed) : passed;
    }
    const idx = hand.indexOf(a.card);
    if (idx < 0) return s;
    if (a.type === 'swap') {
      if (s.swapped || !isDead(s, a.card)) return s;
      const rest = hand.filter((_, i) => i !== idx);
      const drawn = drawOne({ ...s, discard: [...s.discard, a.card] }, by, rest);
      return { ...s, ...drawn, swapped: true, moves: s.moves + 1 };
    }
    if (a.type === 'play') {
      if (!targets(s, by, a.card).includes(a.cell)) return s;
      const team = s.teamOf[by];
      const removed = isOneEyed(a.card);
      const chips = s.chips.slice();
      chips[a.cell] = removed ? -1 : team;
      let next: LineOfFiveState = { ...s, chips, discard: [...s.discard, a.card], last: { by, card: a.card, cell: a.cell, removed }, moves: s.moves + 1 };
      if (!removed) {
        const lines = newLines(next, team, a.cell).map((cells) => ({ team, cells }));
        next = { ...next, lines: [...s.lines, ...lines] };
      }
      const rest = hand.filter((_, i) => i !== idx);
      next = { ...next, ...drawOne(next, by, rest) };
      next = { ...next, passes: 0 };
      if (next.lines.filter((l) => l.team === team).length >= s.need) return { ...next, phase: 'over', winner: team, ending: 'lines' };
      if (boardFull(next)) return endFull(next);
      return { ...next, turn: nextSeat(s.turn, s.players.length), swapped: false };
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = s.players.filter((p) => !roster.includes(p));
    if (!gone.length) return { ...s, roster };
    const wasTurn = current(s);
    const seated = s.players.filter((p) => roster.includes(p));
    const hands = Object.fromEntries(seated.map((p) => [p, s.hands[p]]));
    const discard = [...s.discard, ...gone.flatMap((p) => s.hands[p])];
    let next: LineOfFiveState = { ...s, roster, players: seated, hands, discard, teamOf: Object.fromEntries(seated.map((p) => [p, s.teamOf[p]])) };
    const teamsLeft = new Set(seated.map((p) => s.teamOf[p]));
    if (s.phase === 'play' && teamsLeft.size < 2) {
      return { ...next, phase: 'over', winner: teamsLeft.size ? [...teamsLeft][0] : null, ending: 'lines', turn: 0 };
    }
    let turn = seated.indexOf(wasTurn);
    if (turn < 0) {
      const after = s.players.slice(s.turn + 1).concat(s.players.slice(0, s.turn)).find((p) => seated.includes(p));
      turn = after ? seated.indexOf(after) : 0;
      next = { ...next, swapped: false };
    }
    return { ...next, turn };
  },

  actors: (s) => (s.phase === 'play' ? [current(s)] : []),

  bot(s, me) {
    if (s.phase !== 'play' || current(s) !== me) return null;
    const hand = s.hands[me];
    const team = s.teamOf[me];
    if (!s.swapped) {
      const dead = hand.find((c) => isDead(s, c));
      if (dead) return { type: 'swap', card: dead };
    }
    /** Longest run of `t`'s chips (with corners) through a square, if `t` owned it. */
    const reach = (t: number, cell: number) => {
      let best = 0;
      const x = cell % 10;
      const y = Math.floor(cell / 10);
      for (const [dx, dy] of DIRS) {
        let n = 1;
        for (const sign of [1, -1]) {
          let cx = x + dx * sign;
          let cy = y + dy * sign;
          while (cx >= 0 && cx < 10 && cy >= 0 && cy < 10 && (LOF_CORNERS.includes(cy * 10 + cx) || s.chips[cy * 10 + cx] === t)) {
            n++;
            cx += dx * sign;
            cy += dy * sign;
          }
        }
        best = Math.max(best, n);
      }
      return best;
    };
    const rivals = [...new Set(Object.values(s.teamOf))].filter((t) => t !== team);
    let pick: { card: string; cell: number; score: number } | null = null;
    for (const card of hand) {
      for (const cell of targets(s, me, card)) {
        let score: number;
        if (isOneEyed(card)) {
          score = reach(s.chips[cell], cell) * 12 - 40;
        } else {
          const mine = reach(team, cell);
          const block = Math.max(0, ...rivals.map((t) => reach(t, cell)));
          score = (mine >= 5 ? 1000 : mine * 10) + (block >= 5 ? 500 : block * 7);
          if (isTwoEyed(card)) score -= 35; // save wild jacks
        }
        if (!pick || score > pick.score) pick = { card, cell, score };
      }
    }
    return pick ? { type: 'play', card: pick.card, cell: pick.cell } : { type: 'pass' };
  },

  view(s, me): LineOfFiveView {
    const seated = s.players.includes(me);
    const mine = seated && s.phase === 'play' && current(s) === me;
    return {
      phase: s.phase,
      players: s.players,
      teamOf: s.teamOf,
      teams: s.teams,
      need: s.need,
      chips: s.chips,
      lines: s.lines,
      hand: seated ? s.hands[me] : [],
      counts: Object.fromEntries(s.players.map((p) => [p, s.hands[p].length])),
      options: mine ? Object.fromEntries(s.hands[me].map((c) => [c, targets(s, me, c)])) : {},
      dead: mine && !s.swapped ? s.hands[me].filter((c) => isDead(s, c)) : [],
      stuck: mine && stuck(s, me),
      turn: s.phase === 'play' ? current(s) : null,
      deck: s.deck.length,
      winner: s.winner,
      ending: s.ending,
      last: s.last,
      moves: s.moves,
      games: s.games,
      seated,
    };
  },
};

export interface LineOfFiveView {
  phase: 'play' | 'over';
  players: string[];
  teamOf: Record<string, number>;
  teams: number;
  need: number;
  chips: number[];
  lines: { team: number; cells: number[] }[];
  hand: string[];
  counts: Record<string, number>;
  /** Squares each card in your hand can use, on your turn. */
  options: Record<string, number[]>;
  /** Cards you may swap this turn because both their squares are taken. */
  dead: string[];
  /** Nothing to play or swap: you may pass. */
  stuck: boolean;
  turn: string | null;
  deck: number;
  winner: number | null;
  ending: 'lines' | 'full' | null;
  last: LineOfFiveState['last'];
  moves: number;
  games: number;
  seated: boolean;
}
