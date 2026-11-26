import { describe, expect, it } from 'vitest';
import { nextU32, shuffle } from '../src/shared/engine/rng';
import { initTimedTeams, leaderboard, timedTeamsReducer as tt, type TimedTeamsConfig } from '../src/shared/engine/timedTeams';
import { deckReducer, initDeck } from '../src/shared/engine/deck';
import { splitTeams } from '../src/shared/engine/toolkit';

const cfg: TimedTeamsConfig = { roundSeconds: 60, maxCardsPerRound: null, judgeAfterTime: false, roundsPerTeam: 1, scoring: { correct: 1, pass: 0, foul: -1 } };

describe('rng', () => {
  it('is deterministic and stays uint32', () => {
    expect(nextU32(1)).toEqual(nextU32(1));
    let s = 0xffffffff;
    for (let i = 0; i < 1000; i++) {
      const r = nextU32(s);
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(r.value).toBeLessThan(2 ** 32);
      s = r.state;
    }
  });

  it('shuffle is a permutation and does not mutate input', () => {
    const input = ['a', 'b', 'c', 'd', 'e'];
    const out = shuffle(input, 9).items;
    expect([...out].sort()).toEqual(input);
    expect(input).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('timedTeams', () => {
  const start = () => initTimedTeams({ game: 'charades', config: cfg, teams: ['A', 'B'], cardIds: ['1', '2', '3'], seed: 1 });

  it('sets the round deadline from now + roundSeconds', () => {
    const s = tt(start(), { type: 'startRound', now: 5000 });
    expect(s.phase).toBe('playing');
    expect(s.roundEndsAt).toBe(65000);
    expect(s.currentCardId).not.toBeNull();
  });

  it('reshuffles when the deck runs out instead of stopping', () => {
    let s = tt(start(), { type: 'startRound', now: 0 });
    const seen: string[] = [];
    for (let i = 0; i < 7; i++) {
      seen.push(s.currentCardId!);
      s = tt(s, { type: 'mark', result: 'correct' });
    }
    expect(s.phase).toBe('playing');
    expect(new Set(seen.slice(0, 3)).size).toBe(3);
    expect(s.teams[0].score).toBe(7);
  });

  it('foul costs a point', () => {
    let s = tt(start(), { type: 'startRound', now: 0 });
    s = tt(s, { type: 'mark', result: 'foul' });
    expect(s.teams[0].score).toBe(-1);
  });

  it('ends the game after every team has played roundsPerTeam rounds', () => {
    let s = start();
    for (let i = 0; i < 2; i++) {
      s = tt(s, { type: 'startRound', now: 0 });
      s = tt(s, { type: 'timeUp' });
      s = tt(s, { type: 'nextTurn' });
    }
    expect(s.phase).toBe('gameOver');
  });

  it('single-card rounds end after one mark', () => {
    let s = initTimedTeams({ game: 'draw-it', config: { ...cfg, maxCardsPerRound: 1 }, teams: ['A'], cardIds: ['1', '2'], seed: 3 });
    s = tt(tt(s, { type: 'startRound', now: 0 }), { type: 'mark', result: 'correct' });
    expect(s.phase).toBe('roundOver');
  });

  it('judgeAfterTime keeps the card for judging when time is up', () => {
    let s = initTimedTeams({ game: 'five-second', config: { ...cfg, maxCardsPerRound: 1, judgeAfterTime: true }, teams: ['A'], cardIds: ['1'], seed: 3 });
    s = tt(tt(s, { type: 'startRound', now: 0 }), { type: 'timeUp' });
    expect(s.phase).toBe('judging');
    expect(s.currentCardId).toBe('1');
    s = tt(s, { type: 'mark', result: 'correct' });
    expect(s.phase).toBe('roundOver');
    expect(s.teams[0].score).toBe(1);
  });

  it('an empty deck ends the round immediately', () => {
    const s = tt(initTimedTeams({ game: 'charades', config: cfg, teams: ['A'], cardIds: [], seed: 1 }), { type: 'startRound', now: 0 });
    expect(s.phase).toBe('roundOver');
  });

  it('leaderboard shares places on ties', () => {
    expect(leaderboard([{ name: 'A', score: 2 }, { name: 'B', score: 5 }, { name: 'C', score: 2 }]).map((t) => t.place)).toEqual([1, 2, 2]);
  });
});

describe('deck', () => {
  it('keeps truth and dare piles separate', () => {
    let s = initDeck({ game: 'tod', players: ['A', 'B'], seed: 1, cards: [{ id: 't1', kind: 'truth' }, { id: 'd1', kind: 'dare' }] });
    s = deckReducer(s, { type: 'draw', kind: 'truth' });
    expect(s.currentCardId).toBe('t1');
    s = deckReducer(s, { type: 'draw', kind: 'dare' });
    expect(s.currentCardId).toBe('d1');
  });

  it('rotates turns and clears the card', () => {
    let s = initDeck({ game: 'hot-seat', players: ['A', 'B'], seed: 1, cards: [{ id: 'q1' }] });
    s = deckReducer(deckReducer(s, { type: 'draw' }), { type: 'nextTurn' });
    expect(s.turn).toBe(1);
    expect(s.currentCardId).toBeNull();
    expect(deckReducer(s, { type: 'nextTurn' }).turn).toBe(0);
  });

  it('reveal only works with a card showing', () => {
    const s = initDeck({ game: 'verse', players: [], seed: 1, cards: [{ id: 'v1' }] });
    expect(deckReducer(s, { type: 'reveal' }).revealed).toBe(false);
    expect(deckReducer(deckReducer(s, { type: 'draw' }), { type: 'reveal' }).revealed).toBe(true);
  });
});

describe('splitTeams', () => {
  it('balances team sizes within one', () => {
    const { teams } = splitTeams(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 3, 11);
    expect(teams.map((t) => t.length).sort()).toEqual([2, 2, 3]);
    expect(teams.flat().sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });
});
