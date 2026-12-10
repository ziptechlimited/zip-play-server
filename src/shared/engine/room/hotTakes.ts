// Hot Takes: a spicy opinion; everyone votes agree/disagree and predicts what
// the majority will say. Read the room right for a point; then debate.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, withoutKeys } from './types';

export type HotTakesPhase = 'vote' | 'reveal' | 'final';

export interface HotTakesState {
  phase: HotTakesPhase;
  round: number;
  rounds: number;
  roster: string[];
  players: string[];
  take: string;
  takes: string[];
  order: number[];
  cursor: number;
  rng: number;
  votes: Record<string, { agree: boolean; predict: boolean }>;
  gained: Record<string, number>;
  scores: Record<string, number>;
}

export type HotTakesAction =
  | { type: 'vote'; agree: boolean; predict: boolean }
  | { type: 'closeVote' }
  | { type: 'next' }
  | { type: 'finish' };

export interface HotTakesView {
  phase: HotTakesPhase;
  round: number;
  rounds: number;
  take: string;
  players: string[];
  voted: string[];
  myVote: { agree: boolean; predict: boolean } | null;
  agree: number | null;
  disagree: number | null;
  /** true = most agreed, false = most disagreed, null = tie (only after reveal). */
  majority: boolean | null;
  minority: string[] | null;
  gained: Record<string, number> | null;
  scores: Record<string, number>;
}

function nextTake(s: HotTakesState, players: string[]): HotTakesState {
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  return {
    ...s, phase: 'vote', round: s.round + 1, players, take: s.takes.length ? s.takes[order[cursor]] : '',
    votes: {}, gained: {}, order, cursor: cursor + 1, rng,
  };
}

const tally = (s: HotTakesState) => {
  const agree = Object.values(s.votes).filter((v) => v.agree).length;
  const disagree = Object.keys(s.votes).length - agree;
  return { agree, disagree, majority: agree === disagree ? null : agree > disagree };
};

function reveal(s: HotTakesState): HotTakesState {
  const { majority } = tally(s);
  const gained: Record<string, number> = {};
  const scores = { ...s.scores };
  for (const [pid, v] of Object.entries(s.votes)) {
    const pt = majority !== null && v.predict === majority ? 1 : 0;
    gained[pid] = pt;
    scores[pid] = (scores[pid] ?? 0) + pt;
  }
  return { ...s, phase: 'reveal', gained, scores };
}

const settle = (s: HotTakesState) =>
  s.phase === 'vote' && s.players.length > 0 && s.players.every((p) => p in s.votes) ? reveal(s) : s;

export const hotTakes: RoomGameDef<HotTakesState, HotTakesAction> = {
  id: 'hot-takes',
  minPlayers: 2,
  participants: (s) => s.players,
  waitingOn: (s) => (s.phase === 'vote' ? s.players.filter((p) => !(p in s.votes)) : []),
  unstick: (s) => (s.phase === 'vote' ? { type: 'closeVote' } : null),

  init(ctx: RoomCtx) {
    const players = ids(ctx.players);
    const takes = ctx.cards.map((c) => c.text);
    const r = shuffle(takes.map((_, i) => i), ctx.seed);
    const rounds = typeof ctx.options.rounds === 'number' ? Math.max(1, Math.min(30, Math.floor(ctx.options.rounds))) : 10;
    return nextTake(
      {
        phase: 'vote', round: 0, rounds, roster: players, players, take: '', takes, order: r.items, cursor: 0, rng: r.state,
        votes: {}, gained: {}, scores: Object.fromEntries(players.map((p) => [p, 0])),
      },
      players,
    );
  },

  reduce(s, a, by, isHost) {
    switch (a.type) {
      case 'vote':
        if (s.phase !== 'vote' || !s.players.includes(by) || typeof a.agree !== 'boolean' || typeof a.predict !== 'boolean') return s;
        return settle({ ...s, votes: { ...s.votes, [by]: { agree: a.agree, predict: a.predict } } });
      case 'closeVote':
        return isHost && s.phase === 'vote' && Object.keys(s.votes).length > 0 ? reveal(s) : s;
      case 'next':
        if (!isHost || s.phase !== 'reveal') return s;
        return s.round >= s.rounds ? { ...s, phase: 'final' } : nextTake(s, s.roster);
      case 'finish':
        return isHost && s.phase !== 'final' ? { ...s, phase: 'final' } : s;
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = (p: string) => !roster.includes(p);
    const scores = { ...s.scores };
    for (const p of roster) scores[p] ??= 0;
    return settle({ ...s, roster, scores, players: s.players.filter((p) => !gone(p)), votes: withoutKeys(s.votes, (p) => gone(p)) });
  },

  view(s, me): HotTakesView {
    const shown = s.phase === 'reveal';
    const t = tally(s);
    return {
      phase: s.phase,
      round: s.round,
      rounds: s.rounds,
      take: s.take,
      players: s.players,
      voted: Object.keys(s.votes),
      myVote: s.votes[me] ?? null,
      agree: shown ? t.agree : null,
      disagree: shown ? t.disagree : null,
      majority: shown ? t.majority : null,
      minority: shown && t.majority !== null ? Object.entries(s.votes).filter(([, v]) => v.agree !== t.majority).map(([p]) => p) : null,
      gained: shown ? s.gained : null,
      scores: s.scores,
    };
  },
};
