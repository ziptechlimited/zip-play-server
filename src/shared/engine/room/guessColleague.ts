// Guess the Colleague (Office): everyone answers the same fun prompt
// privately; then the answers are shown anonymously and everyone matches
// each answer to who wrote it.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, withoutKeys } from './types';

export type GuessPhase = 'write' | 'guess' | 'reveal' | 'final';
const MAX_ANSWER = 140;

export interface GuessState {
  phase: GuessPhase;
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
  /** Authors in the order their answers are shown (hidden until reveal). */
  shown: string[];
  guesses: Record<string, Record<string, string>>;
  gained: Record<string, number>;
  scores: Record<string, number>;
}

export type GuessAction =
  | { type: 'submit'; text: string }
  | { type: 'startGuessing' }
  | { type: 'guess'; guesses: Record<string, string> }
  | { type: 'closeGuess' }
  | { type: 'next' }
  | { type: 'finish' };

export interface GuessView {
  phase: GuessPhase;
  round: number;
  rounds: number;
  prompt: string;
  players: string[];
  submitted: string[];
  myAnswer: string | null;
  answers: { index: number; text: string; author: string | null; mine: boolean }[];
  myGuesses: Record<string, string> | null;
  guessed: string[];
  gained: Record<string, number> | null;
  scores: Record<string, number>;
}

function nextPrompt(s: GuessState, players: string[]): GuessState {
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  return {
    ...s, phase: 'write', round: s.round + 1, players, prompt: s.prompts.length ? s.prompts[order[cursor]] : '',
    answers: {}, shown: [], guesses: {}, gained: {}, order, cursor: cursor + 1, rng,
  };
}

function startGuessing(s: GuessState): GuessState {
  const authors = s.players.filter((p) => p in s.answers);
  const r = shuffle(authors, s.rng);
  return { ...s, phase: 'guess', shown: r.items, guesses: {}, rng: r.state };
}

function reveal(s: GuessState): GuessState {
  const gained: Record<string, number> = {};
  const scores = { ...s.scores };
  for (const [voter, map] of Object.entries(s.guesses)) {
    let n = 0;
    s.shown.forEach((author, i) => {
      if (author !== voter && map[String(i)] === author) n += 1;
    });
    gained[voter] = n;
    scores[voter] = (scores[voter] ?? 0) + n;
  }
  return { ...s, phase: 'reveal', gained, scores };
}

/** Everyone who wrote an answer (and is still here) has guessed. */
const guessers = (s: GuessState) => s.players.filter((p) => s.shown.includes(p));

function settle(s: GuessState): GuessState {
  if (s.phase === 'write' && s.players.length >= 3 && s.players.every((p) => p in s.answers)) return startGuessing(s);
  if (s.phase === 'guess') {
    const g = guessers(s);
    if (g.length > 0 && g.every((p) => p in s.guesses)) return reveal(s);
  }
  return s;
}

export const guessColleague: RoomGameDef<GuessState, GuessAction> = {
  id: 'guess-the-colleague',
  minPlayers: 3,
  participants: (s) => s.players,
  waitingOn(s) {
    if (s.phase === 'write') return s.players.filter((p) => !(p in s.answers));
    if (s.phase === 'guess') return guessers(s).filter((p) => !(p in s.guesses));
    return [];
  },
  unstick: (s) => (s.phase === 'write' ? { type: 'startGuessing' } : s.phase === 'guess' ? { type: 'closeGuess' } : null),

  init(ctx: RoomCtx) {
    const players = ids(ctx.players);
    const prompts = ctx.cards.map((c) => c.text);
    const r = shuffle(prompts.map((_, i) => i), ctx.seed);
    const rounds = typeof ctx.options.rounds === 'number' ? Math.max(1, Math.min(20, Math.floor(ctx.options.rounds))) : 5;
    return nextPrompt(
      {
        phase: 'write', round: 0, rounds, roster: players, players, prompt: '', prompts, order: r.items, cursor: 0,
        rng: r.state, answers: {}, shown: [], guesses: {}, gained: {}, scores: Object.fromEntries(players.map((p) => [p, 0])),
      },
      players,
    );
  },

  reduce(s, a, by, isHost) {
    switch (a.type) {
      case 'submit': {
        const text = typeof a.text === 'string' ? a.text.trim().slice(0, MAX_ANSWER) : '';
        if (s.phase !== 'write' || !s.players.includes(by) || !text) return s;
        return settle({ ...s, answers: { ...s.answers, [by]: text } });
      }
      case 'startGuessing':
        return isHost && s.phase === 'write' && Object.keys(s.answers).length >= 3 ? startGuessing(s) : s;
      case 'guess': {
        if (s.phase !== 'guess' || !guessers(s).includes(by) || !a.guesses || typeof a.guesses !== 'object') return s;
        // Keep only valid picks: a known answer index, not your own, naming someone who wrote one.
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(a.guesses)) {
          const i = Number(k);
          if (Number.isInteger(i) && i >= 0 && i < s.shown.length && s.shown[i] !== by && typeof v === 'string' && s.shown.includes(v)) {
            map[String(i)] = v;
          }
        }
        return settle({ ...s, guesses: { ...s.guesses, [by]: map } });
      }
      case 'closeGuess':
        return isHost && s.phase === 'guess' && Object.keys(s.guesses).length > 0 ? reveal(s) : s;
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
    const scores = { ...s.scores };
    for (const p of roster) scores[p] ??= 0;
    // Writers can still join while answers are being written.
    const now = s.phase === 'write' ? roster : s.players.filter((p) => !gone(p));
    return settle({
      ...s, roster, scores, players: now,
      answers: s.phase === 'write' ? withoutKeys(s.answers, (p) => gone(p)) : s.answers,
      guesses: withoutKeys(s.guesses, (p) => gone(p)),
    });
  },

  view(s, me): GuessView {
    const showAuthors = s.phase === 'reveal';
    const listed = s.phase === 'guess' || s.phase === 'reveal';
    return {
      phase: s.phase,
      round: s.round,
      rounds: s.rounds,
      prompt: s.prompt,
      players: s.players,
      submitted: Object.keys(s.answers),
      myAnswer: s.answers[me] ?? null,
      answers: listed
        ? s.shown.map((author, index) => ({ index, text: s.answers[author], author: showAuthors ? author : null, mine: author === me }))
        : [],
      myGuesses: s.guesses[me] ?? null,
      guessed: Object.keys(s.guesses),
      gained: showAuthors ? s.gained : null,
      scores: s.scores,
    };
  },
};
