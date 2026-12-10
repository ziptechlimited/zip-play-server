// Imposter: everyone gets the same secret word except one player, who only
// gets the category. Clue round, then a vote. Server-authoritative.
import { randInt, shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, tallyVotes, withoutKeys } from './types';

export type ImposterPhase = 'reveal' | 'clues' | 'vote' | 'guess' | 'result';

export interface ImposterState {
  phase: ImposterPhase;
  round: number;
  roster: string[];
  players: string[];
  imposterId: string;
  word: string;
  category: string;
  ready: string[];
  turnOrder: string[];
  turn: number;
  /** Which round of clues is being given (1, then 2 after "another round"…). */
  clueRound: number;
  clues: ImposterClue[];
  votes: Record<string, string>;
  accused: string | null;
  caught: boolean | null;
  imposterGuess: 'right' | 'wrong' | null;
  /** What the caught imposter typed as their guess (remote play), if anything. */
  guessText: string | null;
  imposterLeft: boolean;
  scores: Record<string, number>;
  deck: { word: string; category: string }[];
  order: number[];
  cursor: number;
  rng: number;
  options: { typedClues: boolean; imposterSeesCategory: boolean };
}

export interface ImposterClue {
  by: string;
  /** Typed clue, or null when it was said out loud. */
  text: string | null;
  /** Clue round it was given in (1-based). */
  round: number;
}

export type ImposterAction =
  | { type: 'ready' }
  | { type: 'startClues' }
  | { type: 'clue'; text?: string | null }
  | { type: 'skipClue' }
  | { type: 'startVote' }
  | { type: 'moreClues' }
  | { type: 'vote'; target: string }
  | { type: 'closeVote' }
  | { type: 'guessWord'; text?: string }
  | { type: 'imposterGuess'; right: boolean }
  | { type: 'nextRound' };

const MAX_CLUE = 40;

function newRound(s: ImposterState, players: string[]): ImposterState {
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  const entry = s.deck[order[cursor]];
  const pick = randInt(rng, players.length);
  const turns = shuffle(players, pick.state);
  return {
    ...s,
    phase: 'reveal',
    round: s.round + 1,
    players,
    imposterId: players[pick.value],
    word: entry.word,
    category: entry.category,
    ready: [],
    turnOrder: turns.items,
    turn: 0,
    clueRound: 1,
    clues: [],
    votes: {},
    accused: null,
    caught: null,
    imposterGuess: null,
    guessText: null,
    imposterLeft: false,
    order,
    cursor: cursor + 1,
    rng: turns.state,
  };
}

function finishVote(s: ImposterState): ImposterState {
  const tally = tallyVotes(s.votes);
  const top = tally[0];
  const accused = top && (tally.length === 1 || tally[1].count < top.count) ? top.key : null;
  const caught = accused === s.imposterId;
  if (caught) return { ...s, phase: 'guess', accused, caught };
  return { ...s, phase: 'result', accused, caught, scores: { ...s.scores, [s.imposterId]: (s.scores[s.imposterId] ?? 0) + 2 } };
}

/** Auto-advance when everyone in the round has done their part. */
function settle(s: ImposterState): ImposterState {
  if (s.phase === 'reveal' && s.players.every((p) => s.ready.includes(p))) return { ...s, phase: 'clues' };
  if (s.phase === 'clues' && s.turn >= s.turnOrder.length) return { ...s, phase: 'vote' };
  if (s.phase === 'vote' && s.players.every((p) => p in s.votes)) return finishVote(s);
  return s;
}

export const imposter: RoomGameDef<ImposterState, ImposterAction> = {
  id: 'imposter',
  minPlayers: 3,
  participants: (s) => s.players,
  waitingOn(s) {
    if (s.phase === 'reveal') return s.players.filter((p) => !s.ready.includes(p));
    if (s.phase === 'clues') return s.turn < s.turnOrder.length ? [s.turnOrder[s.turn]] : [];
    if (s.phase === 'vote') return s.players.filter((p) => !(p in s.votes));
    return [];
  },
  unstick: (s) => (s.phase === 'reveal' ? { type: 'startClues' } : s.phase === 'clues' ? { type: 'skipClue' } : s.phase === 'vote' ? { type: 'closeVote' } : null),

  init(ctx: RoomCtx): ImposterState {
    const deck = ctx.cards.map((c) => ({ word: c.text, category: c.kind ?? 'Anything' }));
    const shuffled = shuffle(deck.map((_, i) => i), ctx.seed);
    const players = ids(ctx.players);
    const base: ImposterState = {
      phase: 'reveal', round: 0, roster: players, players, imposterId: '', word: '', category: '',
      ready: [], turnOrder: [], turn: 0, clueRound: 1, clues: [], votes: {}, accused: null, caught: null, imposterGuess: null,
      guessText: null, imposterLeft: false, scores: Object.fromEntries(players.map((p) => [p, 0])), deck, order: shuffled.items,
      cursor: 0, rng: shuffled.state,
      options: {
        typedClues: ctx.options.typedClues === true,
        imposterSeesCategory: ctx.options.imposterSeesCategory !== false,
      },
    };
    return newRound(base, players);
  },

  reduce(s, a, by, isHost) {
    const inRound = s.players.includes(by);
    switch (a.type) {
      case 'ready':
        if (s.phase !== 'reveal' || !inRound || s.ready.includes(by)) return s;
        return settle({ ...s, ready: [...s.ready, by] });
      case 'startClues':
        return isHost && s.phase === 'reveal' ? { ...s, phase: 'clues' } : s;
      case 'clue': {
        if (s.phase !== 'clues' || s.turnOrder[s.turn] !== by) return s;
        const text = typeof a.text === 'string' ? a.text.trim().slice(0, MAX_CLUE) || null : null;
        if (s.options.typedClues && !text) return s;
        return settle({ ...s, clues: [...s.clues, { by, text, round: s.clueRound }], turn: s.turn + 1 });
      }
      case 'skipClue':
        if (!isHost || s.phase !== 'clues') return s;
        return settle({ ...s, turn: s.turn + 1 });
      case 'startVote':
        return isHost && s.phase === 'clues' ? { ...s, phase: 'vote' } : s;
      case 'moreClues':
        return isHost && s.phase === 'vote' ? { ...s, phase: 'clues', turn: 0, clueRound: s.clueRound + 1, votes: {} } : s;
      case 'vote':
        if (s.phase !== 'vote' || !inRound || a.target === by || !s.players.includes(a.target)) return s;
        return settle({ ...s, votes: { ...s.votes, [by]: a.target } });
      case 'closeVote':
        return isHost && s.phase === 'vote' && Object.keys(s.votes).length > 0 ? finishVote(s) : s;
      case 'guessWord': {
        // The caught imposter may type their guess (handy when playing remotely).
        if (s.phase !== 'guess' || by !== s.imposterId) return s;
        const text = typeof a.text === 'string' ? a.text.trim().slice(0, MAX_CLUE) || null : null;
        return text ? { ...s, guessText: text } : s;
      }
      case 'imposterGuess': {
        // The crew judges the guess: the host, or any player in the round, but
        // never the imposter (even when the imposter is the host).
        if (s.phase !== 'guess' || by === s.imposterId || !(isHost || inRound)) return s;
        const scores = { ...s.scores };
        if (a.right) scores[s.imposterId] = (scores[s.imposterId] ?? 0) + 1;
        else for (const p of s.players) if (p !== s.imposterId) scores[p] = (scores[p] ?? 0) + 1;
        return { ...s, phase: 'result', imposterGuess: a.right ? 'right' : 'wrong', scores };
      }
      case 'nextRound': {
        if (!isHost || s.phase !== 'result' || s.roster.length < imposter.minPlayers) return s;
        return newRound(s, s.roster);
      }
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const scores = { ...s.scores };
    for (const p of roster) scores[p] ??= 0;
    const gone = (p: string) => !roster.includes(p);
    let next: ImposterState = { ...s, roster, scores };
    if (!s.players.some(gone)) return next;
    if (gone(s.imposterId) && s.phase !== 'result') {
      return { ...next, players: s.players.filter((p) => !gone(p)), phase: 'result', imposterLeft: true, accused: null, caught: null };
    }
    const turnOrder = s.turnOrder.filter((p) => !gone(p));
    next = {
      ...next,
      players: s.players.filter((p) => !gone(p)),
      ready: s.ready.filter((p) => !gone(p)),
      turnOrder,
      // Remaining players before the old turn keep their place; if the current
      // player left, the next one in order inherits the turn.
      turn: s.turnOrder.slice(0, s.turn).filter((p) => !gone(p)).length,
      votes: withoutKeys(s.votes, (voter, target) => gone(voter) || gone(target)),
    };
    return settle(next);
  },

  view(s, me): ImposterView {
    const inRound = s.players.includes(me);
    const isImposter = me === s.imposterId;
    const over = s.phase === 'result' || s.phase === 'guess';
    // While the caught imposter is guessing, everyone but them may see the word.
    const wordShown = s.phase === 'result' || (s.phase === 'guess' && !isImposter);
    return {
      phase: s.phase,
      round: s.round,
      players: s.players,
      me: {
        inRound,
        role: !inRound ? null : isImposter ? 'imposter' : 'crew',
        word: inRound && !isImposter ? s.word : null,
        category: inRound && (!isImposter || s.options.imposterSeesCategory) ? s.category : null,
        ready: s.ready.includes(me),
        vote: s.votes[me] ?? null,
      },
      ready: s.ready,
      turnOrder: s.turnOrder,
      turn: s.turn,
      clueRound: s.clueRound,
      clues: s.clues,
      voted: Object.keys(s.votes),
      votes: over ? s.votes : null,
      accused: s.accused,
      caught: s.caught,
      imposterId: over ? s.imposterId : null,
      word: wordShown ? s.word : null,
      imposterGuess: s.imposterGuess,
      guessText: s.guessText,
      canJudge: s.phase === 'guess' && !isImposter && inRound,
      imposterLeft: s.imposterLeft,
      scores: s.scores,
      options: s.options,
    };
  },
};

export interface ImposterView {
  phase: ImposterPhase;
  round: number;
  players: string[];
  me: { inRound: boolean; role: 'imposter' | 'crew' | null; word: string | null; category: string | null; ready: boolean; vote: string | null };
  ready: string[];
  turnOrder: string[];
  turn: number;
  clueRound: number;
  clues: ImposterClue[];
  voted: string[];
  votes: Record<string, string> | null;
  accused: string | null;
  caught: boolean | null;
  imposterId: string | null;
  word: string | null;
  imposterGuess: 'right' | 'wrong' | null;
  guessText: string | null;
  /** This player may mark the imposter's guess right or wrong (crew in the round; the host is checked separately). */
  canJudge: boolean;
  imposterLeft: boolean;
  scores: Record<string, number>;
  options: { typedClues: boolean; imposterSeesCategory: boolean };
}
