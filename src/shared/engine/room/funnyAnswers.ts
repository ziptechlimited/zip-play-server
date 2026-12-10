// Funny Answers: everyone answers the same prompt, then votes (anonymously)
// for the funniest answer. 100 points per vote, +100 for the round's winner.
// Mobile port: lib/engine/room/funny_answers.dart.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, optInt, tallyVotes, withoutKeys } from './types';

export type FunnyPhase = 'answer' | 'vote' | 'reveal' | 'final';
const MAX_ANSWER = 80;

export interface FunnyState {
  phase: FunnyPhase;
  round: number;
  rounds: number;
  roster: string[];
  players: string[];
  prompt: string;
  prompts: string[];
  order: number[];
  cursor: number;
  rng: number;
  answers: Record<string, string>;
  /** Authors in the (shuffled) order their answers are shown for voting. */
  shown: string[];
  /** voter → author voted for. */
  votes: Record<string, string>;
  gained: Record<string, number>;
  scores: Record<string, number>;
}

export type FunnyAction =
  | { type: 'answer'; text: string }
  | { type: 'closeAnswers' }
  | { type: 'vote'; choice: number }
  | { type: 'closeVote' }
  | { type: 'next' }
  | { type: 'finish' };

function nextPrompt(s: FunnyState, players: string[]): FunnyState {
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  return {
    ...s, phase: 'answer', round: s.round + 1, players, prompt: s.prompts.length ? s.prompts[order[cursor]] : '',
    answers: {}, shown: [], votes: {}, gained: {}, order, cursor: cursor + 1, rng,
  };
}

function toVote(s: FunnyState): FunnyState {
  const authors = s.players.filter((p) => p in s.answers);
  if (authors.length < 2) return reveal({ ...s, shown: authors });
  const r = shuffle(authors, s.rng);
  return { ...s, phase: 'vote', shown: r.items, rng: r.state };
}

function reveal(s: FunnyState): FunnyState {
  const gained: Record<string, number> = Object.fromEntries(s.shown.map((a) => [a, 0]));
  for (const author of Object.values(s.votes)) gained[author] = (gained[author] ?? 0) + 100;
  const tally = tallyVotes(s.votes);
  if (tally.length && (tally.length === 1 || tally[1].count < tally[0].count)) gained[tally[0].key] += 100;
  const scores = { ...s.scores };
  for (const [p, g] of Object.entries(gained)) scores[p] = (scores[p] ?? 0) + g;
  return { ...s, phase: 'reveal', gained, scores };
}

/** Voters who could still vote: in the round, and with someone else's answer to pick. */
const canVote = (s: FunnyState, p: string) => s.shown.some((a) => a !== p);

function settle(s: FunnyState): FunnyState {
  if (s.phase === 'answer' && s.players.length > 0 && s.players.every((p) => p in s.answers)) return toVote(s);
  if (s.phase === 'vote' && s.players.filter((p) => canVote(s, p)).every((p) => p in s.votes)) return reveal(s);
  return s;
}

export const funnyAnswers: RoomGameDef<FunnyState, FunnyAction> = {
  id: 'funny-answers',
  minPlayers: 3,
  participants: (s) => s.players,
  waitingOn(s) {
    if (s.phase === 'answer') return s.players.filter((p) => !(p in s.answers));
    if (s.phase === 'vote') return s.players.filter((p) => canVote(s, p) && !(p in s.votes));
    return [];
  },
  unstick: (s) => (s.phase === 'answer' ? { type: 'closeAnswers' } : s.phase === 'vote' ? { type: 'closeVote' } : null),

  init(ctx: RoomCtx) {
    const prompts = ctx.cards.map((c) => c.text);
    const order = shuffle(prompts.map((_, i) => i), ctx.seed);
    const players = ids(ctx.players);
    const base: FunnyState = {
      phase: 'answer', round: 0, rounds: optInt(ctx.options.rounds, 5, 1, 30), roster: players, players, prompt: '',
      prompts, order: order.items, cursor: 0, rng: order.state, answers: {}, shown: [], votes: {}, gained: {},
      scores: Object.fromEntries(players.map((p) => [p, 0])),
    };
    return nextPrompt(base, players);
  },

  reduce(s, a, by, isHost) {
    const inRound = s.players.includes(by);
    switch (a.type) {
      case 'answer': {
        if (s.phase !== 'answer' || !inRound || typeof a.text !== 'string') return s;
        const text = a.text.trim().slice(0, MAX_ANSWER);
        if (!text) return s;
        return settle({ ...s, answers: { ...s.answers, [by]: text } });
      }
      case 'closeAnswers':
        return isHost && s.phase === 'answer' && Object.keys(s.answers).length > 0 ? toVote(s) : s;
      case 'vote': {
        if (s.phase !== 'vote' || !inRound || !Number.isInteger(a.choice)) return s;
        const author = s.shown[a.choice];
        if (!author || author === by) return s;
        return settle({ ...s, votes: { ...s.votes, [by]: author } });
      }
      case 'closeVote':
        return isHost && s.phase === 'vote' ? reveal(s) : s;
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
    const scores = { ...s.scores };
    for (const p of roster) scores[p] ??= 0;
    const gone = (p: string) => !roster.includes(p);
    const next: FunnyState = {
      ...s,
      roster,
      scores,
      players: s.players.filter((p) => !gone(p)),
      answers: withoutKeys(s.answers, (p) => gone(p)),
      shown: s.shown.filter((p) => !gone(p)),
      votes: withoutKeys(s.votes, (voter, author) => gone(voter) || gone(author)),
    };
    return settle(next);
  },

  view(s, me): FunnyView {
    const showAuthors = s.phase === 'reveal' || s.phase === 'final';
    return {
      phase: s.phase,
      round: s.round,
      rounds: s.rounds,
      prompt: s.prompt,
      players: s.players,
      answered: s.players.filter((p) => p in s.answers),
      myAnswer: s.answers[me] ?? null,
      answers: s.phase === 'answer' ? [] : s.shown.map((author, i) => ({
        choice: i,
        text: s.answers[author] ?? '',
        mine: author === me,
        author: showAuthors ? author : null,
        voters: showAuthors ? Object.keys(s.votes).filter((v) => s.votes[v] === author) : null,
      })),
      voted: Object.keys(s.votes),
      myVote: s.votes[me] !== undefined ? s.shown.indexOf(s.votes[me]) : null,
      gained: showAuthors ? s.gained : null,
      scores: s.scores,
    };
  },
};

export interface FunnyView {
  phase: FunnyPhase;
  round: number;
  rounds: number;
  prompt: string;
  players: string[];
  answered: string[];
  myAnswer: string | null;
  /** Answers in voting order; authors and voters only after the reveal. */
  answers: { choice: number; text: string; mine: boolean; author: string | null; voters: string[] | null }[];
  voted: string[];
  myVote: number | null;
  gained: Record<string, number> | null;
  scores: Record<string, number>;
}
