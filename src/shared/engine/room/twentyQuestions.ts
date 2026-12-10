// 20 Questions: one player thinks of something, everyone else asks yes/no
// questions (typed, so it works from different places). Guess it within 20
// questions to win; otherwise the answerer wins. The answerer rotates.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids } from './types';

export type TwentyQPhase = 'pick' | 'ask' | 'over';
export type TwentyQAnswer = 'yes' | 'no' | 'maybe' | 'correct';
export const TWENTY_Q_CATEGORIES = ['Person', 'Place', 'Thing', 'Animal', 'Food', 'Character'];
const MAX_SECRET = 60;
const MAX_QUESTION = 120;

export interface TwentyQState {
  phase: TwentyQPhase;
  round: number;
  roster: string[];
  rotation: string[];
  answererId: string;
  secret: string;
  category: string;
  suggestion: { text: string; category: string } | null;
  questions: { by: string; text: string; answer: TwentyQAnswer | null }[];
  maxQuestions: number;
  winnerId: string | null;
  outcome: 'guessed' | 'stumped' | 'skipped' | 'left' | null;
  scores: Record<string, number>;
  ideas: { text: string; category: string }[];
  order: number[];
  cursor: number;
  rng: number;
}

export type TwentyQAction =
  | { type: 'suggest' }
  | { type: 'pick'; secret: string; category?: string }
  | { type: 'ask'; text: string }
  | { type: 'answer'; index: number; answer: TwentyQAnswer }
  | { type: 'reveal' }
  | { type: 'nextRound' };

export interface TwentyQView {
  phase: TwentyQPhase;
  round: number;
  answererId: string;
  isAnswerer: boolean;
  secret: string | null;
  category: string;
  suggestion: { text: string; category: string } | null;
  questions: { by: string; text: string; answer: TwentyQAnswer | null }[];
  asked: number;
  maxQuestions: number;
  myPending: boolean;
  winnerId: string | null;
  outcome: TwentyQState['outcome'];
  scores: Record<string, number>;
}

const asked = (s: TwentyQState) => s.questions.filter((q) => q.answer !== null).length;
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function startRound(s: TwentyQState, answererId: string): TwentyQState {
  return {
    ...s, phase: 'pick', round: s.round + 1, answererId, secret: '', category: '', suggestion: null,
    questions: [], winnerId: null, outcome: null,
  };
}

export const twentyQuestions: RoomGameDef<TwentyQState, TwentyQAction> = {
  id: 'twenty-questions',
  minPlayers: 2,
  participants: (s) => s.roster,
  waitingOn(s) {
    if (s.phase === 'pick') return [s.answererId];
    if (s.phase === 'ask' && s.questions.some((q) => q.answer === null)) return [s.answererId];
    return [];
  },
  unstick: (s) => (s.phase === 'pick' || s.phase === 'ask' ? { type: 'reveal' } : null),

  init(ctx: RoomCtx) {
    const players = ids(ctx.players);
    const rot = shuffle(players, ctx.seed);
    const ideas = ctx.cards.map((c) => ({ text: c.text, category: c.kind ?? 'Thing' }));
    const order = shuffle(ideas.map((_, i) => i), rot.state);
    const base: TwentyQState = {
      phase: 'pick', round: 0, roster: players, rotation: rot.items, answererId: '', secret: '', category: '',
      suggestion: null, questions: [], maxQuestions: 20, winnerId: null, outcome: null,
      scores: Object.fromEntries(players.map((p) => [p, 0])), ideas, order: order.items, cursor: 0, rng: order.state,
    };
    return startRound(base, rot.items[0]);
  },

  reduce(s, a, by, isHost) {
    const answerer = by === s.answererId;
    switch (a.type) {
      case 'suggest': {
        if (s.phase !== 'pick' || !answerer || s.ideas.length === 0) return s;
        let { order, cursor, rng } = s;
        if (cursor >= order.length) {
          const r = shuffle(order, rng);
          order = r.items;
          rng = r.state;
          cursor = 0;
        }
        return { ...s, suggestion: s.ideas[order[cursor]], order, cursor: cursor + 1, rng };
      }
      case 'pick': {
        const secret = clean(a.secret, MAX_SECRET);
        if (s.phase !== 'pick' || !answerer || !secret) return s;
        const category = clean(a.category, 20) || 'Thing';
        return { ...s, phase: 'ask', secret, category, suggestion: null };
      }
      case 'ask': {
        const text = clean(a.text, MAX_QUESTION);
        if (s.phase !== 'ask' || answerer || !s.roster.includes(by) || !text) return s;
        if (s.questions.some((q) => q.by === by && q.answer === null)) return s; // one pending question each
        return { ...s, questions: [...s.questions, { by, text, answer: null }] };
      }
      case 'answer': {
        const q = s.questions[a.index];
        if (s.phase !== 'ask' || !answerer || !q || q.answer !== null) return s;
        if (!['yes', 'no', 'maybe', 'correct'].includes(a.answer)) return s;
        const questions = s.questions.map((x, i) => (i === a.index ? { ...x, answer: a.answer } : x));
        const next = { ...s, questions };
        if (a.answer === 'correct') {
          return { ...next, phase: 'over', winnerId: q.by, outcome: 'guessed', scores: { ...s.scores, [q.by]: (s.scores[q.by] ?? 0) + 2 } };
        }
        if (asked(next) >= s.maxQuestions) {
          return {
            ...next, phase: 'over', winnerId: s.answererId, outcome: 'stumped',
            scores: { ...s.scores, [s.answererId]: (s.scores[s.answererId] ?? 0) + 1 },
          };
        }
        return next;
      }
      case 'reveal':
        return isHost && s.phase !== 'over' ? { ...s, phase: 'over', outcome: 'skipped', winnerId: null } : s;
      case 'nextRound': {
        if (!isHost || s.phase !== 'over' || s.rotation.length < 2) return s;
        const i = s.rotation.indexOf(s.answererId);
        return startRound(s, s.rotation[(i + 1) % s.rotation.length]);
      }
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = (p: string) => !roster.includes(p);
    const scores = { ...s.scores };
    for (const p of roster) scores[p] ??= 0;
    const rotation = [...s.rotation.filter((p) => !gone(p)), ...roster.filter((p) => !s.rotation.includes(p))];
    const next: TwentyQState = {
      ...s, roster, scores, rotation,
      // Drop unanswered questions from people who left.
      questions: s.questions.filter((q) => q.answer !== null || !gone(q.by)),
    };
    if (gone(s.answererId) && s.phase !== 'over') return { ...next, phase: 'over', outcome: 'left', winnerId: null };
    return next;
  },

  view(s, me): TwentyQView {
    const isAnswerer = me === s.answererId;
    return {
      phase: s.phase,
      round: s.round,
      answererId: s.answererId,
      isAnswerer,
      secret: isAnswerer || s.phase === 'over' ? s.secret || null : null,
      category: s.category,
      suggestion: isAnswerer ? s.suggestion : null,
      questions: s.questions,
      asked: asked(s),
      maxQuestions: s.maxQuestions,
      myPending: s.questions.some((q) => q.by === me && q.answer === null),
      winnerId: s.winnerId,
      outcome: s.outcome,
      scores: s.scores,
    };
  },
};
