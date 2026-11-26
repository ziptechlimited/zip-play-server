import { describe, expect, it } from 'vitest';
import type { Card } from '../src/shared/engine/types';
import { twentyQuestions, type TwentyQView } from '../src/shared/engine/room/twentyQuestions';
import { trivia, type TriviaView } from '../src/shared/engine/room/trivia';
import { guessColleague, type GuessView } from '../src/shared/engine/room/guessColleague';
import { hotTakes, type HotTakesView } from '../src/shared/engine/room/hotTakes';
import type { RoomPlayer } from '../src/shared/engine/room/types';

const P = (...n: string[]): RoomPlayer[] => n.map((x) => ({ id: x.toLowerCase(), name: x }));
const card = (text: string, extra: Partial<Card> = {}): Card => ({ id: text, text, tier: 'clean', groups: ['*'], ...extra });

describe('20 questions', () => {
  const ideas = [card('Lion', { kind: 'Animal' }), card('Pizza', { kind: 'Food' })];
  const start = () => twentyQuestions.init({ players: P('Ada', 'Bayo', 'Chi'), cards: ideas, seed: 3, options: {} });

  it('only the answerer sees the secret and the suggestion', () => {
    let s = start();
    const ans = s.answererId;
    const other = s.roster.find((p) => p !== ans)!;
    s = twentyQuestions.reduce(s, { type: 'suggest' }, ans, false);
    expect((twentyQuestions.view(s, ans) as TwentyQView).suggestion).not.toBeNull();
    expect((twentyQuestions.view(s, other) as TwentyQView).suggestion).toBeNull();
    expect(twentyQuestions.reduce(s, { type: 'pick', secret: 'x' }, other, false)).toBe(s);
    s = twentyQuestions.reduce(s, { type: 'pick', secret: '  Eiffel Tower ', category: 'Place' }, ans, false);
    expect(s.phase).toBe('ask');
    expect((twentyQuestions.view(s, ans) as TwentyQView).secret).toBe('Eiffel Tower');
    const v = twentyQuestions.view(s, other) as TwentyQView;
    expect(v.secret).toBeNull();
    expect(v.category).toBe('Place');
    expect(JSON.stringify(v)).not.toContain('Eiffel');
  });

  it('a correct guess wins 2 points; one pending question per asker', () => {
    let s = start();
    const ans = s.answererId;
    const [a, b] = s.roster.filter((p) => p !== ans);
    s = twentyQuestions.reduce(s, { type: 'pick', secret: 'Lion' }, ans, false);
    s = twentyQuestions.reduce(s, { type: 'ask', text: 'Is it alive?' }, a, false);
    expect(twentyQuestions.reduce(s, { type: 'ask', text: 'Again?' }, a, false)).toBe(s);
    expect(twentyQuestions.reduce(s, { type: 'ask', text: 'Me?' }, ans, false)).toBe(s);
    s = twentyQuestions.reduce(s, { type: 'answer', index: 0, answer: 'yes' }, ans, false);
    s = twentyQuestions.reduce(s, { type: 'ask', text: 'Is it a lion?' }, b, false);
    s = twentyQuestions.reduce(s, { type: 'answer', index: 1, answer: 'correct' }, ans, false);
    expect(s.phase).toBe('over');
    expect(s.winnerId).toBe(b);
    expect(s.scores[b]).toBe(2);
    expect((twentyQuestions.view(s, a) as TwentyQView).secret).toBe('Lion');
  });

  it('twenty answered questions stump the askers; answerer rotates', () => {
    let s = start();
    const ans = s.answererId;
    const asker = s.roster.find((p) => p !== ans)!;
    s = twentyQuestions.reduce(s, { type: 'pick', secret: 'Moon' }, ans, false);
    for (let i = 0; i < 20; i++) {
      s = twentyQuestions.reduce(s, { type: 'ask', text: `Q${i}` }, asker, false);
      s = twentyQuestions.reduce(s, { type: 'answer', index: i, answer: 'no' }, ans, false);
    }
    expect(s.outcome).toBe('stumped');
    expect(s.scores[ans]).toBe(1);
    const next = twentyQuestions.reduce(s, { type: 'nextRound' }, 'ada', true);
    expect(next.answererId).not.toBe(ans);
    expect(next.phase).toBe('pick');
  });

  it('answerer leaving ends the round', () => {
    const s = start();
    const after = twentyQuestions.syncPlayers(s, P('Ada', 'Bayo', 'Chi').filter((p) => p.id !== s.answererId));
    expect(after.outcome).toBe('left');
  });
});

describe('trivia', () => {
  const qs = [
    card('2+2?', { options: ['4', '3', '5', '22'], answer: '4' }),
    card('Capital of Japan?', { options: ['Tokyo', 'Kyoto', 'Osaka', 'Seoul'], answer: 'Tokyo' }),
  ];
  const start = () => trivia.init({ players: P('Ada', 'Bayo', 'Chi'), cards: qs, seed: 1, options: { rounds: 2, seconds: 10 }, now: 1_000 });

  it('hides the answer until reveal and scores speed', () => {
    let s = start();
    expect(s.deadline).toBe(11_000);
    const v = trivia.view(s, 'ada') as TriviaView;
    expect(v.correct).toBeNull();
    expect(v.options).toHaveLength(4);
    const right = s.current!.answer;
    s = trivia.reduce(s, { type: 'answer', choice: right, at: 1_000 }, 'ada', false); // instant: 1000 pts
    s = trivia.reduce(s, { type: 'answer', choice: right, at: 6_000 }, 'bayo', false); // half time: 750
    expect(trivia.reduce(s, { type: 'answer', choice: 0, at: 2_000 }, 'ada', false)).toBe(s); // one answer each
    s = trivia.reduce(s, { type: 'answer', choice: (right + 1) % 4, at: 2_000 }, 'chi', false);
    expect(s.phase).toBe('reveal');
    expect(s.gained).toEqual({ ada: 1000, bayo: 750 });
    const r = trivia.view(s, 'chi') as TriviaView;
    expect(r.correct).toBe(right);
    expect(r.counts!.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('late answers are refused; time-up only counts after the deadline', () => {
    let s = start();
    expect(trivia.reduce(s, { type: 'answer', choice: 0, at: 12_500 }, 'ada', false)).toBe(s);
    expect(trivia.reduce(s, { type: 'timeUp', at: 5_000 }, 'bayo', false)).toBe(s);
    s = trivia.reduce(s, { type: 'timeUp', at: 11_000 }, 'bayo', false);
    expect(s.phase).toBe('reveal');
    s = trivia.reduce(s, { type: 'next', at: 20_000 }, 'ada', true);
    expect(s.round).toBe(2);
    expect(s.deadline).toBe(30_000);
    expect(s.rounds).toBe(3); // minimum is 3 rounds
    for (const at of [40_000, 60_000]) {
      s = trivia.reduce(s, { type: 'reveal' }, 'ada', true);
      s = trivia.reduce(s, { type: 'next', at }, 'ada', true);
    }
    expect(s.phase).toBe('final');
  });

  it('works with no questions without crashing', () => {
    const s = trivia.init({ players: P('A', 'B'), cards: [], seed: 1, options: {}, now: 0 });
    expect((trivia.view(s, 'a') as TriviaView).question).toBeNull();
  });
});

describe('guess the colleague', () => {
  const start = () => guessColleague.init({ players: P('Ada', 'Bayo', 'Chi'), cards: [card('First job?')], seed: 9, options: { rounds: 1 } });

  it('answers are anonymous until reveal and matches score', () => {
    let s = start();
    s = guessColleague.reduce(s, { type: 'submit', text: 'Paper round' }, 'ada', false);
    s = guessColleague.reduce(s, { type: 'submit', text: 'Waiter' }, 'bayo', false);
    s = guessColleague.reduce(s, { type: 'submit', text: '  Lifeguard ' }, 'chi', false);
    expect(s.phase).toBe('guess');
    const v = guessColleague.view(s, 'ada') as GuessView;
    expect(v.answers.map((a) => a.author)).toEqual([null, null, null]);
    expect(v.answers.filter((a) => a.mine)).toHaveLength(1);
    const idx = (author: string) => String(s.shown.indexOf(author));
    // Ada guesses both right; can't claim her own answer.
    s = guessColleague.reduce(s, { type: 'guess', guesses: { [idx('bayo')]: 'bayo', [idx('chi')]: 'chi', [idx('ada')]: 'ada' } }, 'ada', false);
    expect(Object.keys(s.guesses.ada)).toHaveLength(2);
    s = guessColleague.reduce(s, { type: 'guess', guesses: { [idx('ada')]: 'chi', [idx('chi')]: 'chi' } }, 'bayo', false);
    s = guessColleague.reduce(s, { type: 'guess', guesses: { [idx('ada')]: 'ada', [idx('bayo')]: 'nobody' } }, 'chi', false);
    expect(s.phase).toBe('reveal');
    expect(s.gained).toEqual({ ada: 2, bayo: 1, chi: 1 });
    expect((guessColleague.view(s, 'bayo') as GuessView).answers.every((a) => a.author)).toBe(true);
    expect(guessColleague.reduce(s, { type: 'next' }, 'ada', true).phase).toBe('final');
  });
});

describe('hot takes', () => {
  const start = () => hotTakes.init({ players: P('Ada', 'Bayo', 'Chi'), cards: [card('Cereal is a soup.')], seed: 2, options: { rounds: 1 } });

  it('hides the split until reveal; predicting the majority scores', () => {
    let s = start();
    s = hotTakes.reduce(s, { type: 'vote', agree: true, predict: true }, 'ada', false);
    expect((hotTakes.view(s, 'bayo') as HotTakesView).agree).toBeNull();
    expect(hotTakes.reduce(s, { type: 'vote', agree: 'yes' as never, predict: true }, 'bayo', false)).toBe(s);
    s = hotTakes.reduce(s, { type: 'vote', agree: true, predict: false }, 'bayo', false);
    s = hotTakes.reduce(s, { type: 'vote', agree: false, predict: true }, 'chi', false);
    expect(s.phase).toBe('reveal');
    const v = hotTakes.view(s, 'chi') as HotTakesView;
    expect([v.agree, v.disagree, v.majority]).toEqual([2, 1, true]);
    expect(v.minority).toEqual(['chi']);
    expect(s.gained).toEqual({ ada: 1, bayo: 0, chi: 1 });
  });

  it('a tie scores nobody', () => {
    let s = hotTakes.init({ players: P('A', 'B'), cards: [card('x')], seed: 1, options: {} });
    s = hotTakes.reduce(s, { type: 'vote', agree: true, predict: true }, 'a', false);
    s = hotTakes.reduce(s, { type: 'vote', agree: false, predict: false }, 'b', false);
    expect(s.gained).toEqual({ a: 0, b: 0 });
    expect((hotTakes.view(s, 'a') as HotTakesView).majority).toBeNull();
  });
});
