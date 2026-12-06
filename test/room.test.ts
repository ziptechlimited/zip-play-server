import { describe, expect, it } from 'vitest';
import type { Card } from '../src/shared/engine/types';
import { imposter, type ImposterState } from '../src/shared/engine/room/imposter';
import { mostLikely } from '../src/shared/engine/room/mostLikely';
import { twoTruths, type TwoTruthsState } from '../src/shared/engine/room/twoTruths';
import type { RoomGameDef, RoomPlayer } from '../src/shared/engine/room/types';

const P = (...names: string[]): RoomPlayer[] => names.map((n) => ({ id: n.toLowerCase(), name: n }));
const card = (text: string, kind?: string): Card => ({ id: text, text, tier: 'clean', groups: ['*'], kind });
const words = [card('Pizza', 'Food'), card('Lion', 'Animals'), card('Beach', 'Places')];

function play<S>(game: RoomGameDef<S>, s: S, steps: [string, any, boolean?][]): S {
  for (const [by, a, host] of steps) s = game.reduce(s, a, by, host ?? false);
  return s;
}

describe('imposter', () => {
  const start = (seed = 1) => imposter.init({ players: P('Ada', 'Bayo', 'Chi', 'Dayo'), cards: words, seed, options: {} });

  it('picks exactly one imposter who never sees the word', () => {
    for (let seed = 1; seed < 30; seed++) {
      const s = start(seed);
      const views = s.players.map((p) => imposter.view(s, p) as any);
      const imps = views.filter((v) => v.me.role === 'imposter');
      expect(imps).toHaveLength(1);
      expect(imps[0].me.word).toBeNull();
      expect(imps[0].me.category).toBe(s.category);
      for (const v of views) {
        expect(v.imposterId).toBeNull();
        expect(v.word).toBeNull();
        if (v.me.role === 'crew') expect(v.me.word).toBe(s.word);
      }
      // Nothing in a crew view's JSON names the imposter.
      const crew = views.find((v) => v.me.role === 'crew');
      expect(JSON.stringify(crew)).not.toContain(`"imposterId":"${s.imposterId}"`);
    }
  });

  it('can hide the category from the imposter', () => {
    const s = imposter.init({ players: P('A', 'B', 'C'), cards: words, seed: 3, options: { imposterSeesCategory: false } });
    expect((imposter.view(s, s.imposterId) as any).me.category).toBeNull();
  });

  function toVote(s: ImposterState) {
    s = play(imposter, s, s.players.map((p) => [p, { type: 'ready' }] as [string, any]));
    expect(s.phase).toBe('clues');
    s = play(imposter, s, s.turnOrder.map((p) => [p, { type: 'clue' }] as [string, any]));
    expect(s.phase).toBe('vote');
    return s;
  }

  it('crew catches the imposter; wrong guess gives the crew a point each', () => {
    let s = toVote(start());
    const imp = s.imposterId;
    const crew = s.players.filter((p) => p !== imp);
    s = play(imposter, s, [...crew.map((p) => [p, { type: 'vote', target: imp }] as [string, any]), [imp, { type: 'vote', target: crew[0] }]]);
    expect(s.phase).toBe('guess');
    expect((imposter.view(s, crew[0]) as any).imposterId).toBe(imp);
    expect(imposter.reduce(s, { type: 'imposterGuess', right: true }, imp, false)).toBe(s); // imposter can't self-award
    s = imposter.reduce(s, { type: 'imposterGuess', right: false }, 'ada', true);
    expect(s.phase).toBe('result');
    for (const p of crew) expect(s.scores[p]).toBe(1);
    expect(s.scores[imp]).toBe(0);
  });

  it('a host who is the imposter never sees the word and cannot judge their own guess', () => {
    let seed = 1;
    while (start(seed).imposterId !== 'ada') seed++;
    let s = toVote(start(seed));
    const crew = s.players.filter((p) => p !== 'ada');
    s = play(imposter, s, [...crew.map((p) => [p, { type: 'vote', target: 'ada' }] as [string, any]), ['ada', { type: 'vote', target: crew[0] }]]);
    expect(s.phase).toBe('guess');
    const hostView = imposter.view(s, 'ada') as any;
    expect(hostView.word).toBeNull();
    expect(hostView.me.word).toBeNull();
    expect(hostView.canJudge).toBe(false);
    expect(JSON.stringify(hostView)).not.toContain(`"${s.word}"`);
    expect(imposter.reduce(s, { type: 'imposterGuess', right: true }, 'ada', true)).toBe(s); // host, but the imposter
    // Only the imposter can type a guess, and everyone sees it.
    expect(imposter.reduce(s, { type: 'guessWord', text: 'x' }, crew[0], false)).toBe(s);
    s = imposter.reduce(s, { type: 'guessWord', text: '  Pizza  ' }, 'ada', true);
    expect(s.guessText).toBe('Pizza');
    const crewView = imposter.view(s, crew[1]) as any;
    expect(crewView.word).toBe(s.word);
    expect(crewView.guessText).toBe('Pizza');
    expect(crewView.canJudge).toBe(true);
    // Any crew member can judge, not just the host.
    s = imposter.reduce(s, { type: 'imposterGuess', right: true }, crew[1], false);
    expect(s.phase).toBe('result');
    expect(s.scores.ada).toBe(1);
    expect((imposter.view(s, 'ada') as any).word).toBe(s.word); // revealed once it's over
  });

  it('tags clues with their round, so a second round shows alongside the first', () => {
    let s = toVote(start(4));
    expect(s.clues.every((c) => c.round === 1)).toBe(true);
    expect(s.clueRound).toBe(1);
    s = imposter.reduce(s, { type: 'moreClues' }, 'ada', true);
    expect(s.clueRound).toBe(2);
    s = play(imposter, s, s.turnOrder.map((p) => [p, { type: 'clue' }] as [string, any]));
    expect(s.phase).toBe('vote');
    expect(s.clues.map((c) => c.round)).toEqual([1, 1, 1, 1, 2, 2, 2, 2]);
    expect((imposter.view(s, 'bayo') as any).clueRound).toBe(2);
    // A new game round starts back at clue round 1.
    const imp = s.imposterId;
    const judge = s.players.find((p) => p !== imp)!;
    s = play(imposter, s, s.players.map((p) => [p, { type: 'vote', target: p === imp ? judge : imp }] as [string, any]));
    s = imposter.reduce(s, { type: 'imposterGuess', right: false }, judge, false);
    expect(s.phase).toBe('result');
    s = imposter.reduce(s, { type: 'nextRound' }, 'ada', true);
    expect(s.clueRound).toBe(1);
    expect(s.clues).toEqual([]);
  });

  it('a tied vote lets the imposter escape with 2 points', () => {
    let s = toVote(start(5));
    const [a, b, c, d] = s.players;
    s = play(imposter, s, [[a, { type: 'vote', target: b }], [b, { type: 'vote', target: a }], [c, { type: 'vote', target: a }], [d, { type: 'vote', target: b }]]);
    expect(s.phase).toBe('result');
    expect(s.accused).toBeNull();
    expect(s.scores[s.imposterId]).toBe(2);
  });

  it('rejects out-of-turn clues, self-votes and non-host controls', () => {
    let s = play(imposter, start(), start().players.map((p) => [p, { type: 'ready' }] as [string, any]));
    const notTurn = s.turnOrder[1];
    expect(imposter.reduce(s, { type: 'clue' }, notTurn, false)).toBe(s);
    expect(imposter.reduce(s, { type: 'startVote' }, notTurn, false)).toBe(s);
    s = imposter.reduce(s, { type: 'startVote' }, 'ada', true);
    expect(imposter.reduce(s, { type: 'vote', target: 'ada' }, 'ada', false)).toBe(s);
    expect(imposter.reduce(s, { type: 'vote', target: 'nobody' }, 'ada', false)).toBe(s);
  });

  it('typed clues are required when enabled, and trimmed', () => {
    let s = imposter.init({ players: P('A', 'B', 'C'), cards: words, seed: 2, options: { typedClues: true } });
    s = imposter.reduce(s, { type: 'startClues' }, 'a', true);
    const first = s.turnOrder[0];
    expect(imposter.reduce(s, { type: 'clue', text: '   ' }, first, false)).toBe(s);
    s = imposter.reduce(s, { type: 'clue', text: '  cheesy  ' }, first, false);
    expect(s.clues[0]).toEqual({ by: first, text: 'cheesy', round: 1 });
  });

  it('late joiners watch until the next round; leavers are dropped', () => {
    let s = start();
    s = imposter.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe'));
    expect(s.players).not.toContain('efe');
    expect((imposter.view(s, 'efe') as any).me.role).toBeNull();
    const crewLeaver = s.players.find((p) => p !== s.imposterId)!;
    s = imposter.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe').filter((p) => p.id !== crewLeaver));
    expect(s.players).not.toContain(crewLeaver);
    expect(s.turnOrder).not.toContain(crewLeaver);
  });

  it('the imposter leaving ends the round', () => {
    let s = start();
    s = imposter.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo').filter((p) => p.id !== s.imposterId));
    expect(s.phase).toBe('result');
    expect(s.imposterLeft).toBe(true);
  });

  it('a player leaving mid-clues hands the turn to the next player', () => {
    let s = imposter.reduce(start(9), { type: 'startClues' }, 'ada', true);
    s = imposter.reduce(s, { type: 'clue' }, s.turnOrder[0], false);
    const current = s.turnOrder[1];
    const next = s.turnOrder[2];
    if (current === s.imposterId) return; // covered above
    s = imposter.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo').filter((p) => p.id !== current));
    expect(s.turnOrder[s.turn]).toBe(next);
  });

  it('next round picks a new word and keeps scores', () => {
    let s = toVote(start());
    s = imposter.reduce(s, { type: 'closeVote' }, 'ada', true);
    expect(s).toBe(s); // no votes yet → ignored
    s = play(imposter, s, s.players.map((p, i) => [p, { type: 'vote', target: s.players[(i + 1) % s.players.length] }] as [string, any]));
    if (s.phase === 'guess') s = imposter.reduce(s, { type: 'imposterGuess', right: true }, 'ada', true);
    const before = { ...s.scores };
    const next = imposter.reduce(s, { type: 'nextRound' }, 'ada', true);
    expect(next.round).toBe(2);
    expect(next.phase).toBe('reveal');
    expect(next.scores).toEqual(before);
  });
});

describe('most likely to', () => {
  const prompts = ['Who is most likely to A?', 'Who is most likely to B?'].map((t) => card(t));
  const start = () => mostLikely.init({ players: P('Ada', 'Bayo', 'Chi'), cards: prompts, seed: 1, options: { rounds: 2 } });

  it('keeps votes anonymous and reveals only totals', () => {
    let s = start();
    s = play(mostLikely, s, [['ada', { type: 'vote', target: 'bayo' }], ['bayo', { type: 'vote', target: 'bayo' }]]);
    const v = mostLikely.view(s, 'chi') as any;
    expect(v.voted.sort()).toEqual(['ada', 'bayo']);
    expect(v.myVote).toBeNull();
    expect(JSON.stringify(v)).not.toContain('"ada":"bayo"');
    s = mostLikely.reduce(s, { type: 'vote', target: 'ada' }, 'chi', false);
    expect(s.phase).toBe('reveal');
    const r = mostLikely.view(s, 'chi') as any;
    expect(r.tally).toEqual([{ id: 'bayo', count: 2 }, { id: 'ada', count: 1 }]);
    expect(r.titles.bayo).toBe(1);
    expect(JSON.stringify(r)).not.toContain('"votes"');
  });

  it('ends after the configured number of rounds', () => {
    let s = start();
    s = mostLikely.reduce(s, { type: 'vote', target: 'ada' }, 'ada', false);
    s = mostLikely.reduce(s, { type: 'closeVote' }, 'ada', true);
    s = mostLikely.reduce(s, { type: 'next' }, 'ada', true);
    expect(s.round).toBe(2);
    s = mostLikely.reduce(s, { type: 'closeVote' }, 'ada', true);
    expect(s.phase).toBe('vote'); // no votes → can't close
    s = mostLikely.reduce(s, { type: 'vote', target: 'chi' }, 'bayo', false);
    s = mostLikely.reduce(s, { type: 'closeVote' }, 'ada', true);
    s = mostLikely.reduce(s, { type: 'next' }, 'ada', true);
    expect(s.phase).toBe('final');
  });

  it('the last non-voter leaving completes the round', () => {
    let s = start();
    s = play(mostLikely, s, [['ada', { type: 'vote', target: 'bayo' }], ['bayo', { type: 'vote', target: 'ada' }]]);
    s = mostLikely.syncPlayers(s, P('Ada', 'Bayo'));
    expect(s.phase).toBe('reveal');
  });

  it('votes for someone who left are dropped so voters can re-vote', () => {
    let s = start();
    s = play(mostLikely, s, [['ada', { type: 'vote', target: 'chi' }], ['bayo', { type: 'vote', target: 'chi' }]]);
    s = mostLikely.syncPlayers(s, P('Ada', 'Bayo'));
    expect(s.phase).toBe('vote');
    expect(s.votes).toEqual({});
  });
});

describe('two truths and a lie', () => {
  const entry = (lie: number) => ({ type: 'submit', statements: ['one', 'two', 'three'], lie });
  const start = () => twoTruths.init({ players: P('Ada', 'Bayo', 'Chi'), cards: [], seed: 4, options: {} });

  it('validates submissions', () => {
    const s = start();
    expect(twoTruths.reduce(s, { type: 'submit', statements: ['a', 'b'], lie: 0 }, 'ada', false)).toBe(s);
    expect(twoTruths.reduce(s, { type: 'submit', statements: ['a', ' ', 'c'], lie: 0 }, 'ada', false)).toBe(s);
    expect(twoTruths.reduce(s, { type: 'submit', statements: ['a', 'b', 'c'], lie: 3 }, 'ada', false)).toBe(s);
    const long = twoTruths.reduce(s, { type: 'submit', statements: ['x'.repeat(500), 'b', 'c'], lie: 1 }, 'ada', false);
    expect(long.entries.ada.statements[0]).toHaveLength(120);
  });

  it('hides the lie until reveal, then scores guessers and the spotlight', () => {
    let s: TwoTruthsState = play(twoTruths, start(), [['ada', entry(2)], ['bayo', entry(0)], ['chi', entry(1)]]);
    expect(s.phase).toBe('guess');
    const star = s.spotlightOrder[0];
    const others = s.players.filter((p) => p !== star);
    const v = twoTruths.view(s, others[0]) as any;
    expect(v.statements).toEqual(['one', 'two', 'three']);
    expect(v.lie).toBeNull();
    expect(twoTruths.reduce(s, { type: 'guess', index: 0 }, star, false)).toBe(s); // spotlight can't guess
    const lie = s.entries[star].lie;
    s = play(twoTruths, s, [[others[0], { type: 'guess', index: lie }], [others[1], { type: 'guess', index: (lie + 1) % 3 }]]);
    expect(s.phase).toBe('reveal');
    expect((twoTruths.view(s, others[0]) as any).lie).toBe(lie);
    expect(s.scores[others[0]]).toBe(1);
    expect(s.scores[others[1]]).toBe(0);
    expect(s.scores[star]).toBe(1);
  });

  it('runs every spotlight then finishes', () => {
    let s: TwoTruthsState = play(twoTruths, start(), [['ada', entry(0)], ['bayo', entry(0)], ['chi', entry(0)]]);
    for (let i = 0; i < 3; i++) {
      s = twoTruths.reduce(s, { type: 'closeGuess' }, 'ada', true);
      const g = s.players.find((p) => p !== s.spotlightOrder[s.spot])!;
      s = twoTruths.reduce(s, { type: 'guess', index: 0 }, g, false);
      s = twoTruths.reduce(s, { type: 'closeGuess' }, 'ada', true);
      expect(s.phase).toBe('reveal');
      s = twoTruths.reduce(s, { type: 'next' }, 'ada', true);
    }
    expect(s.phase).toBe('final');
  });

  it('host can start once two people have written; late joiners can write', () => {
    let s = play(twoTruths, start(), [['ada', entry(0)]]);
    expect(twoTruths.reduce(s, { type: 'startGuessing' }, 'ada', true)).toBe(s);
    s = twoTruths.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo'));
    expect(s.players).toContain('dayo');
    s = twoTruths.reduce(s, entry(1) as any, 'dayo', false);
    s = twoTruths.reduce(s, { type: 'startGuessing' }, 'ada', true);
    expect(s.phase).toBe('guess');
    expect(s.spotlightOrder.sort()).toEqual(['ada', 'dayo']);
  });

  it('spotlight leaving moves on', () => {
    let s: TwoTruthsState = play(twoTruths, start(), [['ada', entry(0)], ['bayo', entry(0)], ['chi', entry(0)]]);
    const star = s.spotlightOrder[0];
    s = twoTruths.syncPlayers(s, P('Ada', 'Bayo', 'Chi').filter((p) => p.id !== star));
    expect(s.spotlightOrder).not.toContain(star);
    expect(s.spotlightOrder[s.spot]).toBeDefined();
    expect(s.phase).toBe('guess');
  });
});
