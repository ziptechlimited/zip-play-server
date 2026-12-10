// Two Truths and a Lie: everyone writes three statements, then each player
// takes the spotlight while the others guess which one is the lie.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, withoutKeys } from './types';

export type TwoTruthsPhase = 'write' | 'guess' | 'reveal' | 'final';

export interface Entry {
  statements: string[];
  lie: number;
}

export interface TwoTruthsState {
  phase: TwoTruthsPhase;
  roster: string[];
  players: string[];
  entries: Record<string, Entry>;
  spotlightOrder: string[];
  spot: number;
  guesses: Record<string, number>;
  scores: Record<string, number>;
  rng: number;
}

export type TwoTruthsAction =
  | { type: 'submit'; statements: string[]; lie: number }
  | { type: 'startGuessing' }
  | { type: 'guess'; index: number }
  | { type: 'closeGuess' }
  | { type: 'next' };

export const MAX_STATEMENT = 120;

const spotlight = (s: TwoTruthsState) => s.spotlightOrder[s.spot];
const guessers = (s: TwoTruthsState) => s.players.filter((p) => p !== spotlight(s));

function startGuessing(s: TwoTruthsState): TwoTruthsState {
  const authors = s.players.filter((p) => p in s.entries);
  const r = shuffle(authors, s.rng);
  return { ...s, phase: 'guess', spotlightOrder: r.items, spot: 0, guesses: {}, rng: r.state };
}

function reveal(s: TwoTruthsState): TwoTruthsState {
  const star = spotlight(s);
  const lie = s.entries[star].lie;
  const scores = { ...s.scores };
  for (const [voter, idx] of Object.entries(s.guesses)) {
    if (idx === lie) scores[voter] = (scores[voter] ?? 0) + 1;
    else scores[star] = (scores[star] ?? 0) + 1;
  }
  return { ...s, phase: 'reveal', scores };
}

function settle(s: TwoTruthsState): TwoTruthsState {
  if (s.phase === 'write' && s.players.length >= 2 && s.players.every((p) => p in s.entries)) return startGuessing(s);
  if (s.phase === 'guess') {
    if (spotlight(s) === undefined) return { ...s, phase: 'final' };
    const g = guessers(s);
    if (g.every((p) => p in s.guesses)) return reveal(s);
  }
  return s;
}

export const twoTruths: RoomGameDef<TwoTruthsState, TwoTruthsAction> = {
  id: 'two-truths',
  minPlayers: 3,
  participants: (s) => s.players,
  waitingOn(s) {
    if (s.phase === 'write') return s.players.filter((p) => !(p in s.entries));
    if (s.phase === 'guess') return guessers(s).filter((p) => !(p in s.guesses));
    return [];
  },
  unstick: (s) => (s.phase === 'write' ? { type: 'startGuessing' } : s.phase === 'guess' ? { type: 'closeGuess' } : null),

  init(ctx: RoomCtx) {
    const players = ids(ctx.players);
    return {
      phase: 'write', roster: players, players, entries: {}, spotlightOrder: [], spot: 0, guesses: {},
      scores: Object.fromEntries(players.map((p) => [p, 0])), rng: ctx.seed >>> 0,
    };
  },

  reduce(s, a, by, isHost) {
    switch (a.type) {
      case 'submit': {
        if (s.phase !== 'write' || !s.players.includes(by)) return s;
        if (!Array.isArray(a.statements) || a.statements.length !== 3) return s;
        const statements = a.statements.map((t) => String(t ?? '').trim().slice(0, MAX_STATEMENT));
        if (statements.some((t) => !t) || ![0, 1, 2].includes(a.lie)) return s;
        return settle({ ...s, entries: { ...s.entries, [by]: { statements, lie: a.lie } } });
      }
      case 'startGuessing':
        return isHost && s.phase === 'write' && Object.keys(s.entries).length >= 2 ? startGuessing(s) : s;
      case 'guess':
        if (s.phase !== 'guess' || !guessers(s).includes(by) || ![0, 1, 2].includes(a.index)) return s;
        return settle({ ...s, guesses: { ...s.guesses, [by]: a.index } });
      case 'closeGuess':
        return isHost && s.phase === 'guess' && Object.keys(s.guesses).length > 0 ? reveal(s) : s;
      case 'next':
        if (!isHost || s.phase !== 'reveal') return s;
        return settle({ ...s, phase: 'guess', spot: s.spot + 1, guesses: {} });
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = (p: string) => !roster.includes(p);
    const scores = { ...s.scores };
    for (const p of roster) scores[p] ??= 0;
    // New arrivals can still write while the room is in the writing phase.
    const playersNow = s.phase === 'write' ? roster : s.players.filter((p) => !gone(p));
    const current = spotlight(s);
    const spotlightOrder = s.spotlightOrder.filter((p) => !gone(p));
    let next: TwoTruthsState = {
      ...s, roster, scores, players: playersNow,
      entries: withoutKeys(s.entries, (p) => gone(p)),
      guesses: withoutKeys(s.guesses, (p) => gone(p)),
      spotlightOrder,
      spot: s.spotlightOrder.slice(0, s.spot).filter((p) => !gone(p)).length,
    };
    // Spotlight player left mid-reveal: move on as if the host pressed next.
    if (current !== undefined && gone(current) && next.phase === 'reveal') next = { ...next, phase: 'guess', guesses: {} };
    return settle(next);
  },

  view(s, me): TwoTruthsView {
    const star = spotlight(s);
    const entry = star ? s.entries[star] : undefined;
    const showLie = s.phase === 'reveal';
    return {
      phase: s.phase,
      players: s.players,
      submitted: Object.keys(s.entries),
      mine: s.entries[me] ?? null,
      spotlight: s.phase === 'write' || s.phase === 'final' ? null : star ?? null,
      spot: s.spot,
      total: s.spotlightOrder.length,
      statements: entry && s.phase !== 'write' ? entry.statements : null,
      lie: showLie && entry ? entry.lie : null,
      myGuess: s.guesses[me] ?? null,
      guessed: Object.keys(s.guesses),
      guesses: showLie ? s.guesses : null,
      scores: s.scores,
    };
  },
};

export interface TwoTruthsView {
  phase: TwoTruthsPhase;
  players: string[];
  submitted: string[];
  mine: Entry | null;
  spotlight: string | null;
  spot: number;
  total: number;
  statements: string[] | null;
  lie: number | null;
  myGuess: number | null;
  guessed: string[];
  guesses: Record<string, number> | null;
  scores: Record<string, number>;
}
