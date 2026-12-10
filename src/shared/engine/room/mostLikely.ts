// Most Likely To: a prompt, an anonymous vote for a player, then a reveal.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, tallyVotes, withoutKeys } from './types';

export type MostLikelyPhase = 'vote' | 'reveal' | 'final';

export interface MostLikelyState {
  phase: MostLikelyPhase;
  round: number;
  rounds: number;
  roster: string[];
  players: string[];
  prompt: string;
  votes: Record<string, string>;
  tally: { id: string; count: number }[] | null;
  titles: Record<string, number>;
  prompts: string[];
  order: number[];
  cursor: number;
  rng: number;
}

export type MostLikelyAction =
  | { type: 'vote'; target: string }
  | { type: 'closeVote' }
  | { type: 'next' }
  | { type: 'finish' };

function nextPrompt(s: MostLikelyState, players: string[]): MostLikelyState {
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  return {
    ...s, phase: 'vote', round: s.round + 1, players, prompt: s.prompts[order[cursor]],
    votes: {}, tally: null, order, cursor: cursor + 1, rng,
  };
}

function reveal(s: MostLikelyState): MostLikelyState {
  const tally = tallyVotes(s.votes).map((t) => ({ id: t.key, count: t.count }));
  const top = tally[0]?.count ?? 0;
  const titles = { ...s.titles };
  for (const t of tally) if (t.count === top && top > 0) titles[t.id] = (titles[t.id] ?? 0) + 1;
  return { ...s, phase: 'reveal', tally, titles };
}

const settle = (s: MostLikelyState) =>
  s.phase === 'vote' && s.players.length > 0 && s.players.every((p) => p in s.votes) ? reveal(s) : s;

export const mostLikely: RoomGameDef<MostLikelyState, MostLikelyAction> = {
  id: 'most-likely-to',
  minPlayers: 3,
  participants: (s) => s.players,
  waitingOn: (s) => (s.phase === 'vote' ? s.players.filter((p) => !(p in s.votes)) : []),
  unstick: (s) => (s.phase === 'vote' ? { type: 'closeVote' } : null),

  init(ctx: RoomCtx) {
    const prompts = ctx.cards.map((c) => c.text);
    const r = shuffle(prompts.map((_, i) => i), ctx.seed);
    const players = ids(ctx.players);
    const rounds = typeof ctx.options.rounds === 'number' ? Math.max(1, Math.min(50, Math.floor(ctx.options.rounds))) : 10;
    return nextPrompt(
      {
        phase: 'vote', round: 0, rounds, roster: players, players, prompt: '', votes: {}, tally: null,
        titles: Object.fromEntries(players.map((p) => [p, 0])), prompts, order: r.items, cursor: 0, rng: r.state,
      },
      players,
    );
  },

  reduce(s, a, by, isHost) {
    switch (a.type) {
      case 'vote':
        if (s.phase !== 'vote' || !s.players.includes(by) || !s.players.includes(a.target)) return s;
        return settle({ ...s, votes: { ...s.votes, [by]: a.target } });
      case 'closeVote':
        return isHost && s.phase === 'vote' && Object.keys(s.votes).length > 0 ? reveal(s) : s;
      case 'next':
        if (!isHost || s.phase !== 'reveal') return s;
        return s.round >= s.rounds ? { ...s, phase: 'final' } : nextPrompt(s, s.roster);
      case 'finish':
        return isHost && s.phase !== 'final' ? { ...s, phase: 'final' } : s;
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = (p: string) => !roster.includes(p);
    const titles = { ...s.titles };
    for (const p of roster) titles[p] ??= 0;
    return settle({
      ...s,
      roster,
      titles,
      players: s.players.filter((p) => !gone(p)),
      votes: withoutKeys(s.votes, (voter, target) => gone(voter) || gone(target)),
    });
  },

  view(s, me): MostLikelyView {
    return {
      phase: s.phase,
      round: s.round,
      rounds: s.rounds,
      players: s.players,
      prompt: s.prompt,
      myVote: s.votes[me] ?? null,
      voted: Object.keys(s.votes),
      // Anonymous: only counts, never who voted for whom.
      tally: s.tally,
      titles: s.titles,
    };
  },
};

export interface MostLikelyView {
  phase: MostLikelyPhase;
  round: number;
  rounds: number;
  players: string[];
  prompt: string;
  myVote: string | null;
  voted: string[];
  tally: { id: string; count: number }[] | null;
  titles: Record<string, number>;
}
