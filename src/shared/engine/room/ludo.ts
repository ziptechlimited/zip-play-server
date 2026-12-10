// Ludo: 2–4 players race four tokens round the board and into home.
// Roll a 6 to bring a token out; 6s, captures and reaching home earn another
// roll; three 6s in a row and the turn passes. Mobile port: lib/engine/room/ludo.dart.
import { randInt, shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, nextSeat } from './types';

/** Token progress: -1 in the yard, 0..50 round the track, 51..55 the home column, 56 home. */
export const LUDO_HOME = 56;
const TRACK = 52;
/** Track squares where nobody can be captured: each colour's start and the stars. */
export const LUDO_SAFE = [0, 8, 13, 21, 26, 34, 39, 47];

export type LudoPhase = 'roll' | 'move' | 'over';

export interface LudoState {
  phase: LudoPhase;
  roster: string[];
  /** Seated players in turn order (max 4). */
  players: string[];
  /** Colour 0–3 (red, green, yellow, blue) per player: the board quarter they start from. */
  colors: Record<string, number>;
  tokens: Record<string, number[]>;
  turn: number;
  dice: number | null;
  sixes: number;
  /** Tokens the current player may move with this roll. */
  movable: number[];
  winner: string | null;
  /** Finishing order (winner first). */
  finished: string[];
  last: { by: string; token: number; from: number; to: number; captured: { player: string; token: number }[] } | null;
  /** Short story of what just happened, for the screen. */
  event: string | null;
  rolls: number;
  rng: number;
}

export type LudoAction = { type: 'roll' } | { type: 'move'; token: number } | { type: 'rematch' };

/** Global track square (0–51) for a token, or null in the yard / home column / home. */
export function ludoSquare(color: number, progress: number): number | null {
  return progress >= 0 && progress <= 50 ? (color * 13 + progress) % TRACK : null;
}

function canMove(progress: number, dice: number): boolean {
  if (progress === LUDO_HOME) return false;
  if (progress < 0) return dice === 6;
  return progress + dice <= LUDO_HOME;
}

function movableTokens(s: LudoState, player: string, dice: number): number[] {
  return s.tokens[player].map((p, i) => (canMove(p, dice) ? i : -1)).filter((i) => i >= 0);
}

const current = (s: LudoState) => s.players[s.turn];

function startTurn(s: LudoState, turn: number): LudoState {
  return { ...s, phase: 'roll', turn, dice: null, sixes: 0, movable: [] };
}

function nextTurn(s: LudoState): LudoState {
  let t = s.turn;
  for (let i = 0; i < s.players.length; i++) {
    t = nextSeat(t, s.players.length);
    if (!s.finished.includes(s.players[t])) break;
  }
  return startTurn(s, t);
}

function seat(players: string[], seed: number) {
  const order = shuffle(players.slice(0, 4), seed);
  const seated = order.items;
  // Two players sit opposite each other; three or four take the quarters in order.
  const layout = seated.length === 2 ? [0, 2] : [0, 1, 2, 3];
  return {
    players: seated,
    colors: Object.fromEntries(seated.map((p, i) => [p, layout[i]])),
    tokens: Object.fromEntries(seated.map((p) => [p, [-1, -1, -1, -1]])),
    rng: order.state,
  };
}

function applyMove(s: LudoState, token: number): LudoState {
  const me = current(s);
  const dice = s.dice!;
  const from = s.tokens[me][token];
  const to = from < 0 ? 0 : from + dice;
  const tokens: Record<string, number[]> = { ...s.tokens, [me]: s.tokens[me].map((p, i) => (i === token ? to : p)) };
  const captured: { player: string; token: number }[] = [];
  const square = ludoSquare(s.colors[me], to);
  if (square !== null && !LUDO_SAFE.includes(square)) {
    for (const other of s.players) {
      if (other === me) continue;
      tokens[other] = tokens[other].map((p, i) => {
        if (ludoSquare(s.colors[other], p) === square) {
          captured.push({ player: other, token: i });
          return -1;
        }
        return p;
      });
    }
  }
  const home = to === LUDO_HOME;
  const done = tokens[me].every((p) => p === LUDO_HOME);
  let next: LudoState = {
    ...s,
    tokens,
    last: { by: me, token, from, to, captured },
    event: captured.length ? 'capture' : home ? 'home' : from < 0 ? 'out' : 'move',
  };
  if (done) {
    const finished = [...s.finished, me];
    next = { ...next, finished, winner: s.winner ?? me };
    // The race ends as soon as someone is home; the rest are ranked by progress.
    return { ...next, phase: 'over', dice: null, movable: [] };
  }
  const bonus = (dice === 6 && s.sixes < 3) || captured.length > 0 || home;
  return bonus ? { ...next, phase: 'roll', dice: null, movable: [] } : nextTurn(next);
}

export const ludo: RoomGameDef<LudoState, LudoAction> = {
  id: 'ludo',
  minPlayers: 2,
  participants: (s) => s.players,
  maxPlayers: 4,

  init(ctx: RoomCtx): LudoState {
    const seated = seat(ids(ctx.players), ctx.seed);
    return {
      phase: 'roll', roster: ids(ctx.players), ...seated, turn: 0, dice: null, sixes: 0, movable: [],
      winner: null, finished: [], last: null, event: null, rolls: 0,
    };
  },

  reduce(s, a, by, isHost) {
    if (a.type === 'rematch') {
      if (!isHost || s.phase !== 'over' || s.roster.length < 2) return s;
      const seated = seat(s.roster, s.rng);
      return { ...s, phase: 'roll', ...seated, turn: 0, dice: null, sixes: 0, movable: [], winner: null, finished: [], last: null, event: null };
    }
    if (s.phase === 'over' || by !== current(s)) return s;
    if (a.type === 'roll') {
      if (s.phase !== 'roll') return s;
      const r = randInt(s.rng, 6);
      const dice = r.value + 1;
      const sixes = dice === 6 ? s.sixes + 1 : 0;
      const rolled: LudoState = { ...s, rng: r.state, dice, sixes, rolls: s.rolls + 1, last: null };
      if (sixes === 3) return nextTurn({ ...rolled, event: 'threeSixes' });
      const movable = movableTokens(rolled, by, dice);
      if (movable.length === 0) return nextTurn({ ...rolled, event: 'noMove' });
      // Only one choice (or every choice ends up the same): move it straight away.
      const targets = new Set(movable.map((t) => s.tokens[by][t]));
      if (movable.length === 1 || targets.size === 1) return applyMove({ ...rolled, phase: 'move', movable }, movable[0]);
      return { ...rolled, phase: 'move', movable, event: null };
    }
    if (a.type === 'move') {
      if (s.phase !== 'move' || !s.movable.includes(a.token)) return s;
      return applyMove(s, a.token);
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = s.players.filter((p) => !roster.includes(p));
    if (!gone.length) return { ...s, roster };
    const wasTurn = current(s);
    const seated = s.players.filter((p) => roster.includes(p));
    const tokens = Object.fromEntries(seated.map((p) => [p, s.tokens[p]]));
    const colors = Object.fromEntries(seated.map((p) => [p, s.colors[p]]));
    const finished = s.finished.filter((p) => roster.includes(p));
    let next: LudoState = { ...s, roster, players: seated, tokens, colors, finished };
    if (s.phase !== 'over' && seated.length < 2) {
      return { ...next, phase: 'over', winner: seated[0] ?? null, dice: null, movable: [], turn: 0 };
    }
    if (s.phase === 'over') return { ...next, turn: Math.min(s.turn, Math.max(0, seated.length - 1)) };
    if (seated.includes(wasTurn)) return { ...next, turn: seated.indexOf(wasTurn) };
    // The player whose turn it was left: the next seat starts a fresh turn.
    const after = s.players.slice(s.turn + 1).concat(s.players.slice(0, s.turn)).find((p) => seated.includes(p))!;
    next = startTurn(next, seated.indexOf(after));
    return next;
  },

  actors: (s) => (s.phase === 'over' ? [] : [current(s)]),

  bot(s, me) {
    if (s.phase === 'over' || current(s) !== me) return null;
    if (s.phase === 'roll') return { type: 'roll' };
    // Score each movable token; ties go to the lowest index.
    let best = s.movable[0];
    let bestScore = -Infinity;
    for (const t of s.movable) {
      const from = s.tokens[me][t];
      const to = from < 0 ? 0 : from + s.dice!;
      const square = ludoSquare(s.colors[me], to);
      let score = to - Math.max(from, 0);
      if (to === LUDO_HOME) score += 80;
      if (from < 0) score += 50;
      if (square !== null) {
        const safe = LUDO_SAFE.includes(square);
        if (safe) score += 15;
        for (const other of s.players) {
          if (other === me) continue;
          for (const p of s.tokens[other]) {
            const os = ludoSquare(s.colors[other], p);
            if (os === null) continue;
            if (os === square && !safe) score += 100; // capture
            // An opponent 1–6 squares behind could hit us here.
            const behind = (square - os + TRACK) % TRACK;
            if (!safe && behind >= 1 && behind <= 6) score -= 25;
          }
        }
      } else if (to >= 51) {
        score += 30; // into the home column: safe for good
      }
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return { type: 'move', token: best };
  },

  view(s, me): LudoView {
    return {
      phase: s.phase,
      players: s.players,
      colors: s.colors,
      tokens: s.tokens,
      turn: s.players[s.turn] ?? null,
      dice: s.dice,
      movable: s.players[s.turn] === me ? s.movable : [],
      winner: s.winner,
      finished: s.finished,
      last: s.last,
      event: s.event,
      rolls: s.rolls,
      seated: s.players.includes(me),
    };
  },
};

export interface LudoView {
  phase: LudoPhase;
  players: string[];
  colors: Record<string, number>;
  tokens: Record<string, number[]>;
  turn: string | null;
  dice: number | null;
  movable: number[];
  winner: string | null;
  finished: string[];
  last: LudoState['last'];
  event: string | null;
  /** Counts rolls, so the screen can replay the dice animation each time. */
  rolls: number;
  seated: boolean;
}
