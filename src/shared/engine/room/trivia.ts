// Group Trivia: everyone answers the same multiple-choice question against a
// timer; faster correct answers score more. Times come from the server.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { actionTime, ids, withoutKeys } from './types';

export type TriviaPhase = 'question' | 'reveal' | 'final';

interface Question {
  text: string;
  options: string[];
  answer: number;
  category: string;
}

export interface TriviaState {
  phase: TriviaPhase;
  round: number;
  rounds: number;
  seconds: number;
  roster: string[];
  players: string[];
  bank: { text: string; options: string[]; correct: string; category: string }[];
  order: number[];
  cursor: number;
  rng: number;
  current: Question | null;
  askedAt: number;
  deadline: number;
  answers: Record<string, { choice: number; at: number }>;
  gained: Record<string, number>;
  scores: Record<string, number>;
}

export type TriviaAction =
  | { type: 'answer'; choice: number; at?: number }
  | { type: 'timeUp'; at?: number }
  | { type: 'reveal' }
  | { type: 'next'; at?: number }
  | { type: 'finish' };

export interface TriviaView {
  phase: TriviaPhase;
  round: number;
  rounds: number;
  seconds: number;
  players: string[];
  category: string | null;
  question: string | null;
  options: string[];
  deadline: number;
  myChoice: number | null;
  answered: string[];
  correct: number | null;
  counts: number[] | null;
  gained: Record<string, number> | null;
  scores: Record<string, number>;
}

const BASE_POINTS = 500;
const SPEED_POINTS = 500;
const GRACE_MS = 1000;

function ask(s: TriviaState, now: number, players: string[]): TriviaState {
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  const q = s.bank.length > 0 ? s.bank[order[cursor]] : null;
  const mixed = shuffle(q?.options ?? [], rng);
  return {
    ...s,
    phase: 'question',
    round: s.round + 1,
    players,
    current: q ? { text: q.text, options: mixed.items, answer: mixed.items.indexOf(q.correct), category: q.category } : null,
    askedAt: now,
    deadline: now + s.seconds * 1000,
    answers: {},
    gained: {},
    order,
    cursor: cursor + 1,
    rng: mixed.state,
  };
}

function reveal(s: TriviaState): TriviaState {
  const gained: Record<string, number> = {};
  const scores = { ...s.scores };
  const total = s.seconds * 1000;
  for (const [pid, a] of Object.entries(s.answers)) {
    if (a.choice !== s.current?.answer) continue;
    const left = Math.max(0, Math.min(total, s.deadline - a.at));
    const pts = BASE_POINTS + Math.round((SPEED_POINTS * left) / total);
    gained[pid] = pts;
    scores[pid] = (scores[pid] ?? 0) + pts;
  }
  return { ...s, phase: 'reveal', gained, scores };
}

const settle = (s: TriviaState) =>
  s.phase === 'question' && s.players.length > 0 && s.players.every((p) => p in s.answers) ? reveal(s) : s;

export const trivia: RoomGameDef<TriviaState, TriviaAction> = {
  id: 'trivia',
  minPlayers: 2,
  participants: (s) => s.players,

  init(ctx: RoomCtx) {
    const bank = ctx.cards
      .filter((c) => c.options?.length === 4 && c.answer && c.options.includes(c.answer))
      .map((c) => ({ text: c.text, options: c.options!, correct: c.answer!, category: c.kind ?? 'General' }));
    const r = shuffle(bank.map((_, i) => i), ctx.seed);
    const num = (v: unknown, dflt: number, lo: number, hi: number) =>
      typeof v === 'number' ? Math.max(lo, Math.min(hi, Math.floor(v))) : dflt;
    const players = ids(ctx.players);
    const base: TriviaState = {
      phase: 'question', round: 0, rounds: num(ctx.options.rounds, 10, 3, 30), seconds: num(ctx.options.seconds, 20, 5, 60),
      roster: players, players, bank, order: r.items, cursor: 0, rng: r.state, current: null, askedAt: 0, deadline: 0,
      answers: {}, gained: {}, scores: Object.fromEntries(players.map((p) => [p, 0])),
    };
    return ask(base, ctx.now ?? 0, players);
  },

  reduce(s, a, by, isHost) {
    const at = actionTime(a);
    switch (a.type) {
      case 'answer':
        if (s.phase !== 'question' || !s.players.includes(by) || by in s.answers) return s;
        if (!Number.isInteger(a.choice) || a.choice < 0 || a.choice > 3 || at > s.deadline + GRACE_MS) return s;
        return settle({ ...s, answers: { ...s.answers, [by]: { choice: a.choice, at } } });
      case 'timeUp':
        // Anyone may call time, but only once the server clock says it's up.
        return s.phase === 'question' && at >= s.deadline ? reveal(s) : s;
      case 'reveal':
        return isHost && s.phase === 'question' ? reveal(s) : s;
      case 'next':
        if (!isHost || s.phase !== 'reveal') return s;
        return s.round >= s.rounds ? { ...s, phase: 'final' } : ask(s, at, s.roster);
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
    return settle({
      ...s, roster, scores,
      players: s.players.filter((p) => !gone(p)),
      answers: withoutKeys(s.answers, (p) => gone(p)),
    });
  },

  view(s, me): TriviaView {
    const showAnswer = s.phase === 'reveal';
    const counts = [0, 0, 0, 0];
    for (const a of Object.values(s.answers)) counts[a.choice] += 1;
    return {
      phase: s.phase,
      round: s.round,
      rounds: s.rounds,
      seconds: s.seconds,
      players: s.players,
      category: s.current?.category ?? null,
      question: s.phase === 'final' ? null : s.current?.text ?? null,
      options: s.phase === 'final' ? [] : s.current?.options ?? [],
      deadline: s.deadline,
      myChoice: s.answers[me]?.choice ?? null,
      answered: Object.keys(s.answers),
      correct: showAnswer ? s.current?.answer ?? null : null,
      counts: showAnswer ? counts : null,
      gained: showAnswer ? s.gained : null,
      scores: s.scores,
    };
  },
};
