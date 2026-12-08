// Regenerates fixtures/cases/*.json from the scenarios below using the TS
// engine as the reference. Run after an intentional engine change, then make
// the Dart port pass `flutter test test/parity_test.dart`.
import { chess } from '../src/shared/engine/room/chess';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFixture, type Fixture } from '../fixtures/run';

const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const charadesCfg = { roundSeconds: 60, maxCardsPerRound: null, judgeAfterTime: false, roundsPerTeam: 2, scoring: { correct: 1, pass: 0, foul: -1 } };
const fiveCfg = { roundSeconds: 5, maxCardsPerRound: 1, judgeAfterTime: true, roundsPerTeam: 1, scoring: { correct: 1, pass: 0, foul: 0 } };

const P = (...names: string[]) => names.map((n) => ({ id: n.toLowerCase(), name: n }));
const word = (text: string, kind: string) => ({ id: text, text, kind, tier: 'clean', groups: ['*'] });
const words = [word('Pizza', 'Food'), word('Lion', 'Animals'), word('Beach', 'Places'), word('Doctor', 'Jobs')];
const prompts = ['Who is most likely to A?', 'Who is most likely to B?', 'Who is most likely to C?'].map((t) => ({ id: t, text: t, tier: 'clean', groups: ['*'] }));
const act = (by: string, action: object, host = false) => ({ by, host, action });
const four = P('Ada', 'Bayo', 'Chi', 'Dayo');
const askPrompts = ['First job?', 'Karaoke song?', 'Hidden talent?'].map((t) => ({ id: t, text: t, tier: 'clean', groups: ['*'] }));
const everyone = (type: string, extra: object = {}) => four.map((p) => act(p.id, { type, ...extra }));

const scenarios: Fixture[] = [
  { name: 'rng-seed-0', engine: 'rng', init: { seed: 0, count: 8 } },
  { name: 'rng-seed-max', engine: 'rng', init: { seed: 4294967295, count: 8 } },
  { name: 'rng-seed-12345', engine: 'rng', init: { seed: 12345, count: 8 } },
  {
    name: 'charades-full-game', engine: 'timedTeams',
    init: { game: 'charades', config: charadesCfg, teams: ['Lions', 'Eagles'], cardIds: ids('c', 7), seed: 42 },
    actions: [
      { type: 'startRound', now: 1000 }, { type: 'mark', result: 'correct' }, { type: 'mark', result: 'pass' },
      { type: 'mark', result: 'correct' }, { type: 'mark', result: 'foul' }, { type: 'timeUp' }, { type: 'nextTurn' },
      { type: 'startRound', now: 70000 }, { type: 'mark', result: 'correct' }, { type: 'mark', result: 'correct' },
      { type: 'mark', result: 'correct' }, { type: 'mark', result: 'correct' }, { type: 'endRound' }, { type: 'nextTurn' },
      { type: 'startRound', now: 140000 }, { type: 'mark', result: 'correct' }, { type: 'timeUp' }, { type: 'nextTurn' },
      { type: 'startRound', now: 210000 }, { type: 'timeUp' }, { type: 'nextTurn' },
      { type: 'adjustScore', team: 1, delta: 2 },
    ],
  },
  {
    name: 'charades-ignores-invalid', engine: 'timedTeams',
    init: { game: 'charades', config: charadesCfg, teams: ['A', 'B', 'C'], cardIds: ids('x', 3), seed: 7 },
    actions: [{ type: 'mark', result: 'correct' }, { type: 'nextTurn' }, { type: 'timeUp' }, { type: 'adjustScore', team: 9, delta: 5 },
      { type: 'startRound', now: 0 }, { type: 'startRound', now: 5 }, { type: 'mark', result: 'correct' }],
  },
  {
    name: 'five-second-judging', engine: 'timedTeams',
    init: { game: 'five-second', config: fiveCfg, teams: ['Ada', 'Bayo', 'Chi'], cardIds: ids('f', 4), seed: 99 },
    actions: [
      { type: 'startRound', now: 0 }, { type: 'timeUp' }, { type: 'mark', result: 'correct' }, { type: 'nextTurn' },
      { type: 'startRound', now: 10 }, { type: 'mark', result: 'correct' }, { type: 'nextTurn' },
      { type: 'startRound', now: 20 }, { type: 'timeUp' }, { type: 'mark', result: 'pass' }, { type: 'nextTurn' },
    ],
  },
  {
    name: 'truth-or-dare-piles', engine: 'deck',
    init: { game: 'truth-or-dare', players: ['Ada', 'Bayo', 'Chi'], seed: 2024,
      cards: [...ids('t', 4).map((id) => ({ id, kind: 'truth' })), ...ids('d', 3).map((id) => ({ id, kind: 'dare' }))] },
    actions: [
      { type: 'draw', kind: 'truth' }, { type: 'nextTurn' }, { type: 'draw', kind: 'dare' }, { type: 'draw', kind: 'dare' },
      { type: 'nextTurn' }, { type: 'draw' }, { type: 'draw', kind: 'dare' }, { type: 'draw', kind: 'dare' },
      { type: 'draw', kind: 'missing' }, { type: 'setPlayers', players: ['Ada'] }, { type: 'nextTurn' },
    ],
  },
  {
    name: 'verse-reveal-and-reshuffle', engine: 'deck',
    init: { game: 'finish-the-verse', players: [], seed: 5, cards: ids('v', 3).map((id) => ({ id })) },
    actions: [{ type: 'reveal' }, { type: 'draw' }, { type: 'reveal' }, { type: 'draw' }, { type: 'draw' }, { type: 'draw' },
      { type: 'draw' }, { type: 'nextTurn' }],
  },
  {
    name: 'scoreboard', engine: 'scoreboard', init: { names: ['Red', 'Blue'] },
    actions: [{ type: 'add', team: 0, delta: 3 }, { type: 'add', team: 1, delta: -1 }, { type: 'add', team: 5, delta: 1 },
      { type: 'setTeams', names: ['Blue', 'Red', 'Green'] }, { type: 'add', team: 2, delta: 2 }],
  },
  { name: 'split-teams', engine: 'splitTeams', init: { names: ['Ada', 'Bayo', 'Chi', 'Dayo', 'Efe', 'Femi', 'Gbenga'], teamCount: 3, seed: 314 } },
  { name: 'spin', engine: 'spin', init: { count: 9, seed: 271828 } },
  ...(['charades', 'forbidden-words'] as const).map((id): Fixture => ({
    name: `mirror-${id}`, engine: 'mirrorTimed',
    init: {
      state: { game: id, config: { ...charadesCfg, scoring: { correct: 1, pass: 0, foul: -1 } }, teams: ['Lions', 'Eagles'], cardIds: ['c1', 'c2', 'c3'], seed: 8 },
      game: { id, name: id === 'charades' ? 'Charades' : 'Forbidden Words', groupNames: { church: 'Bible Charades' }, config: id === 'charades' ? {} : { mirrorHidesCard: true } },
      group: 'church',
      cards: {
        c1: { id: 'c1', text: 'Lion', tier: 'clean', groups: ['*'] },
        c2: { id: 'c2', text: 'Pizza', tier: 'clean', groups: ['*'], banned: ['cheese', 'slice', 'Italian', 'delivery', 'pepperoni'] },
        c3: { id: 'c3', text: 'Rain', tier: 'clean', groups: ['*'] },
      },
      now: 31_500,
    },
    actions: [{ type: 'startRound', now: 1000 }, { type: 'mark', result: 'correct' }, { type: 'mark', result: 'foul' }],
  })),
  // ── Room games (server engine is the reference for the phone's Local Play port) ──
  ...[11, 12, 13].map((seed): Fixture => ({
    name: `room-imposter-round-${seed}`, engine: 'room',
    init: { game: 'imposter', players: four, cards: words, seed, options: {} },
    actions: [
      ...everyone('ready'),
      // Clues: try every player each time; only the one whose turn it is counts.
      ...Array.from({ length: 4 }, () => everyone('clue')).flat(),
      act('ada', { type: 'vote', target: 'bayo' }), act('bayo', { type: 'vote', target: 'chi' }),
      act('chi', { type: 'vote', target: 'bayo' }), act('dayo', { type: 'vote', target: 'bayo' }),
      act('ada', { type: 'imposterGuess', right: false }, true),
      act('ada', { type: 'nextRound' }, true),
    ],
  })),
  {
    name: 'room-imposter-tie-and-host-controls', engine: 'room',
    init: { game: 'imposter', players: four, cards: words, seed: 21, options: { typedClues: true, imposterSeesCategory: false } },
    actions: [
      act('bayo', { type: 'startClues' }), act('ada', { type: 'startClues' }, true),
      ...Array.from({ length: 4 }, () => four.map((p) => act(p.id, { type: 'clue', text: `  ${p.name}'s clue  ` }))).flat(),
      act('ada', { type: 'moreClues' }, true), act('ada', { type: 'skipClue' }, true), act('ada', { type: 'startVote' }, true),
      act('ada', { type: 'vote', target: 'bayo' }), act('bayo', { type: 'vote', target: 'ada' }),
      act('chi', { type: 'vote', target: 'chi' }), act('ada', { type: 'closeVote' }, true),
    ],
  },
  {
    // Seed 2 makes Ada (the host) the imposter: she must not see the word or judge her own guess.
    name: 'room-imposter-host-is-imposter', engine: 'room',
    init: { game: 'imposter', players: four, cards: words, seed: 2, options: { typedClues: true } },
    actions: [
      ...everyone('ready'),
      ...Array.from({ length: 4 }, () => four.map((p) => act(p.id, { type: 'clue', text: `${p.name} one` }))).flat(),
      act('ada', { type: 'moreClues' }, true),
      ...Array.from({ length: 4 }, () => four.map((p) => act(p.id, { type: 'clue', text: `${p.name} two` }))).flat(),
      act('ada', { type: 'vote', target: 'bayo' }), act('bayo', { type: 'vote', target: 'ada' }),
      act('chi', { type: 'vote', target: 'ada' }), act('dayo', { type: 'vote', target: 'ada' }),
      act('bayo', { type: 'guessWord', text: 'not mine' }),
      act('ada', { type: 'guessWord', text: '  pizza?  ' }, true),
      act('ada', { type: 'imposterGuess', right: true }, true),
      act('chi', { type: 'imposterGuess', right: true }),
    ],
  },
  {
    name: 'room-imposter-joins-and-leaves', engine: 'room',
    init: { game: 'imposter', players: four, cards: words, seed: 5, options: {} },
    actions: [
      { sync: P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe') },
      act('efe', { type: 'ready' }), ...everyone('ready'),
      act('ada', { type: 'clue' }), act('bayo', { type: 'clue' }),
      { sync: P('Ada', 'Chi', 'Dayo', 'Efe') },
      ...Array.from({ length: 3 }, () => everyone('clue')).flat(),
      { sync: P('Ada', 'Bayo', 'Dayo', 'Efe') },
    ],
  },
  {
    name: 'room-most-likely', engine: 'room',
    init: { game: 'most-likely-to', players: four, cards: prompts, seed: 9, options: { rounds: 2 } },
    actions: [
      act('ada', { type: 'vote', target: 'chi' }), act('bayo', { type: 'vote', target: 'chi' }),
      act('chi', { type: 'vote', target: 'ada' }), act('chi', { type: 'vote', target: 'nobody' }),
      { sync: P('Ada', 'Bayo', 'Chi') },
      act('ada', { type: 'next' }, true),
      act('ada', { type: 'vote', target: 'bayo' }), act('ada', { type: 'closeVote' }, true),
      act('ada', { type: 'next' }, true),
    ],
  },
  {
    name: 'room-most-likely-tie-and-finish', engine: 'room',
    init: { game: 'most-likely-to', players: four, cards: prompts, seed: 2, options: { rounds: 7.9 } },
    actions: [...four.map((p, i) => act(p.id, { type: 'vote', target: four[i % 2].id })), act('ada', { type: 'finish' }, true)],
  },
  {
    name: 'room-two-truths', engine: 'room',
    init: { game: 'two-truths', players: four, cards: [], seed: 31, options: {} },
    actions: [
      act('ada', { type: 'submit', statements: [' one ', 'two', 'three'], lie: 2 }),
      act('bayo', { type: 'submit', statements: ['a', 'b'], lie: 0 }),
      act('bayo', { type: 'submit', statements: ['x'.repeat(130), 'b', 'c'], lie: 0 }),
      { sync: P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe') },
      act('chi', { type: 'submit', statements: ['p', 'q', 'r'], lie: 1 }),
      act('ada', { type: 'startGuessing' }, true),
      ...['ada', 'bayo', 'chi', 'dayo', 'efe'].map((id, i) => act(id, { type: 'guess', index: i % 3 })),
      act('ada', { type: 'closeGuess' }, true),
      act('ada', { type: 'next' }, true),
      { sync: P('Ada', 'Bayo', 'Dayo', 'Efe') },
      ...['ada', 'bayo', 'dayo', 'efe'].map((id) => act(id, { type: 'guess', index: 0 })),
      act('ada', { type: 'next' }, true),
      ...['ada', 'bayo', 'dayo', 'efe'].map((id) => act(id, { type: 'guess', index: 1 })),
      act('ada', { type: 'next' }, true),
    ],
  },
  // ── Phase 4 room games ──
  {
    name: 'room-twenty-questions', engine: 'room',
    init: { game: 'twenty-questions', players: P('Ada', 'Bayo', 'Chi'), seed: 14, options: {},
      cards: [word('Lion', 'Animal'), word('Pizza', 'Food'), word('Moon', 'Place')] },
    actions: [
      // Whoever answers, try the actions from everyone: only valid ones count.
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'suggest' })),
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'pick', secret: '  The Eiffel Tower  ', category: 'Place' })),
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'ask', text: `Is it big, ${p}?` })),
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'ask', text: 'second?' })),
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'answer', index: 0, answer: 'yes' })),
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'answer', index: 1, answer: 'maybe' })),
      { sync: P('Ada', 'Bayo', 'Chi', 'Dayo') },
      act('dayo', { type: 'ask', text: 'Is it in Paris?' }),
      ...['ada', 'bayo', 'chi'].map((p) => act(p, { type: 'answer', index: 2, answer: 'correct' })),
      act('ada', { type: 'nextRound' }, true),
      { sync: P('Ada', 'Chi', 'Dayo') },
    ],
  },
  {
    name: 'room-twenty-questions-stumped', engine: 'room',
    init: { game: 'twenty-questions', players: P('Ada', 'Bayo'), seed: 2, options: {}, cards: [] },
    actions: [
      ...['ada', 'bayo'].map((p) => act(p, { type: 'pick', secret: 'Moon' })),
      // Each round: both try to ask (only the asker can), then both try to answer.
      ...Array.from({ length: 21 }, (_, i) => [
        ...['ada', 'bayo'].map((p) => act(p, { type: 'ask', text: `Q${i}` })),
        ...['ada', 'bayo'].map((p) => act(p, { type: 'answer', index: i, answer: 'no' })),
      ]).flat(),
      act('bayo', { type: 'reveal' }, true),
    ],
  },
  {
    name: 'room-trivia', engine: 'room',
    init: {
      game: 'trivia', players: P('Ada', 'Bayo', 'Chi'), seed: 6, now: 1000, options: { rounds: 3, seconds: 10 },
      cards: [
        { id: 'q1', text: '2+2?', options: ['4', '3', '5', '22'], answer: '4', kind: 'Maths', tier: 'clean', groups: ['*'] },
        { id: 'q2', text: 'Capital of Japan?', options: ['Tokyo', 'Kyoto', 'Osaka', 'Seoul'], answer: 'Tokyo', tier: 'clean', groups: ['*'] },
      ],
    },
    actions: [
      // With seed 6 the right answers are option 3, then 0, then 0.
      { by: 'ada', action: { type: 'answer', choice: 3, at: 1000 } },
      { by: 'bayo', action: { type: 'answer', choice: 3, at: 4000 } },
      { by: 'bayo', action: { type: 'answer', choice: 0, at: 4500 } },
      { by: 'chi', action: { type: 'answer', choice: 2, at: 12_001 } },
      { by: 'chi', action: { type: 'timeUp', at: 5000 } },
      { by: 'chi', action: { type: 'timeUp', at: 11_000 } },
      act('ada', { type: 'next', at: 20_000 }, true),
      { by: 'ada', action: { type: 'answer', choice: 0, at: 23_000 } },
      { sync: P('Ada', 'Bayo') },
      { by: 'bayo', action: { type: 'answer', choice: 1, at: 25_000 } },
      act('ada', { type: 'next', at: 30_000 }, true),
      act('ada', { type: 'reveal' }, true),
      act('ada', { type: 'next', at: 40_000 }, true),
    ],
  },
  {
    name: 'room-guess-the-colleague', engine: 'room',
    init: { game: 'guess-the-colleague', players: four, seed: 8, options: { rounds: 2 }, cards: askPrompts },
    actions: [
      act('ada', { type: 'submit', text: '  Paper round ' }), act('bayo', { type: 'submit', text: '' }), act('bayo', { type: 'submit', text: 'Waiter' }),
      { sync: P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe') },
      act('chi', { type: 'submit', text: 'Lifeguard' }), act('ada', { type: 'startGuessing' }, true),
      ...['ada', 'bayo', 'chi'].map((p, i) => act(p, { type: 'guess', guesses: { '0': ['ada', 'bayo', 'chi'][i], '1': 'chi', '2': 'ada', '7': 'bayo' } })),
      act('ada', { type: 'next' }, true),
      ...['ada', 'bayo', 'chi', 'dayo', 'efe'].map((p) => act(p, { type: 'submit', text: `${p} answer` })),
      ...['ada', 'bayo', 'chi', 'dayo'].map((p) => act(p, { type: 'guess', guesses: { '0': 'efe', '1': 'dayo', '2': 'ada', '3': 'bayo', '4': 'chi' } })),
      { sync: P('Ada', 'Bayo', 'Chi', 'Dayo') },
      act('ada', { type: 'next' }, true),
    ],
  },
  {
    name: 'room-hot-takes', engine: 'room',
    init: { game: 'hot-takes', players: four, seed: 4, options: { rounds: 2 }, cards: askPrompts },
    actions: [
      act('ada', { type: 'vote', agree: true, predict: true }), act('bayo', { type: 'vote', agree: 'yes', predict: true }),
      act('bayo', { type: 'vote', agree: false, predict: true }), act('chi', { type: 'vote', agree: true, predict: false }),
      { sync: P('Ada', 'Bayo', 'Chi') },
      act('ada', { type: 'next' }, true),
      act('ada', { type: 'vote', agree: false, predict: false }), act('ada', { type: 'closeVote' }, true),
      act('ada', { type: 'next' }, true),
    ],
  },
  {
    // After Dark drops Clean cards only from piles with SPICY_MIN (15)+ spicier cards.
    name: 'content-after-dark-focus', engine: 'decksFor',
    init: {
      gameId: 'truth-or-dare',
      decks: [
        { id: 'spicy', game: 'truth-or-dare', title: 'Spicy', groups: ['friends', 'campus'], cards: [
          ...ids('ct', 4).map((id) => ({ id, text: id, kind: 'truth', tier: 'clean', groups: ['*'] })),
          ...ids('rt', 6).map((id) => ({ id, text: id, kind: 'truth', tier: 'regular', groups: ['*'] })),
          ...ids('at', 9).map((id) => ({ id, text: id, kind: 'truth', tier: 'afterDark', groups: ['friends'] })),
          ...ids('cd', 3).map((id) => ({ id, text: id, kind: 'dare', tier: 'clean', groups: ['*'] })),
          ...ids('ad', 5).map((id) => ({ id, text: id, kind: 'dare', tier: 'afterDark', groups: ['*'] })),
        ] },
        { id: 'clean-only', game: 'truth-or-dare', title: 'Clean', groups: ['*'], cards: ids('c', 3).map((id) => ({ id, text: id, tier: 'clean', groups: ['*'] })) },
        { id: 'office', game: 'truth-or-dare', title: 'Office', groups: ['office'], cards: [{ id: 'o1', text: 'o1', tier: 'clean', groups: ['office'] }] },
        { id: 'other-game', game: 'hot-seat', title: 'Other', groups: ['*'], cards: [{ id: 'h1', text: 'h1', tier: 'clean', groups: ['*'] }] },
      ],
      sessions: [
        { group: 'friends', tier: 'afterDark', isPublic: false },
        { group: 'campus', tier: 'afterDark', isPublic: false },
        { group: 'friends', tier: 'afterDark', isPublic: true },
        { group: 'friends', tier: 'regular', isPublic: false },
        { group: 'office', tier: 'afterDark', isPublic: false },
      ],
    },
  },
  {
    name: 'room-sounds', engine: 'roomSound',
    init: { cases: [
      ['most-likely-to', null, { phase: 'vote' }], ['most-likely-to', { phase: 'vote' }, { phase: 'vote' }],
      ['most-likely-to', { phase: 'vote' }, { phase: 'reveal' }], ['most-likely-to', { phase: 'reveal' }, { phase: 'final' }],
      ['trivia', { phase: 'question' }, { phase: 'reveal', myChoice: 2, correct: 2 }], ['trivia', { phase: 'question' }, { phase: 'reveal', myChoice: 1, correct: 2 }],
      ['trivia', { phase: 'question' }, { phase: 'reveal', myChoice: null, correct: 0 }], ['trivia', { phase: 'reveal' }, { phase: 'question' }],
      ['imposter', null, { phase: 'reveal' }], ['imposter', { phase: 'reveal' }, { phase: 'clues' }], ['imposter', { phase: 'vote' }, { phase: 'result' }],
      ['twenty-questions', { phase: 'pick' }, { phase: 'ask' }], ['twenty-questions', { phase: 'ask' }, { phase: 'over' }],
      ['two-truths', { phase: 'write' }, { phase: 'guess' }], ['hot-takes', null, null], ['guess-the-colleague', { phase: 'guess' }, {}],
    ] },
  },
  // ── Table games: computer players play them out (checks the bots too) ──
  ...[1, 2].map((seed): Fixture => ({ name: `bots-ludo-4p-${seed}`, engine: 'roomBots', init: { game: 'ludo', players: four, seed, limit: 2000 } })),
  { name: 'bots-ludo-2p', engine: 'roomBots', init: { game: 'ludo', players: P('Ada', 'Bayo'), seed: 7, limit: 2000 } },
  { name: 'bots-chess', engine: 'roomBots', init: { game: 'chess', players: P('Ada', 'Bayo'), seed: 3, limit: 120 } },
  {
    name: 'chess-specials', engine: 'roomBots',
    // Ada is white with seed 4; castling, en passant, then the bots finish 20 more plies.
    init: { game: 'chess', players: P('Ada', 'Bayo'), seed: 4, limit: 20 },
    actions: (() => {
      const { white, black } = chess.init({ players: P('Ada', 'Bayo'), cards: [], seed: 4, options: {} });
      // e4 a6 Nf3 a5 Be2 a4 O-O h6 b4 axb3 (en passant), plus one illegal move that must be ignored.
      return ([[12, 28], [48, 40], [6, 21], [40, 32], [5, 12], [32, 24], [4, 6], [55, 47], [9, 25], [24, 17]] as const)
        .map(([from, to], i) => act(i % 2 === 0 ? white : black, { type: 'move', from, to }))
        .concat([act(black, { type: 'move', from: 0, to: 0 })]);
    })(),
  },
  ...[[2, 1], [3, 2], [6, 3]].map(([n, seed]): Fixture => ({ name: `bots-shapes-${n}p`, engine: 'roomBots', init: { game: 'shapes', players: P(...['Ada', 'Bayo', 'Chi', 'Dayo', 'Efe', 'Femi'].slice(0, n)), seed, limit: 3000 } })),
  ...[[2, 4], [4, 5]].map(([n, seed]): Fixture => ({ name: `bots-joker-${n}p`, engine: 'roomBots', init: { game: 'joker', players: P(...['Ada', 'Bayo', 'Chi', 'Dayo'].slice(0, n)), seed, limit: 3000 } })),
  ...[[2, 1], [3, 3], [4, 2]].map(([n, seed]): Fixture => ({ name: `bots-line-of-five-${n}p`, engine: 'roomBots', init: { game: 'line-of-five', players: P(...['Ada', 'Bayo', 'Chi', 'Dayo'].slice(0, n)), seed, limit: 3000 } })),
  {
    name: 'room-funny-answers', engine: 'room',
    init: { game: 'funny-answers', players: four, cards: ['Worst pilot announcement', 'Bad restaurant name', 'Honest bank slogan'].map((t) => word(t, 'x')), seed: 12, options: { rounds: 2 } },
    actions: [
      act('ada', { type: 'answer', text: '  Brace for impact, just kidding  ' }), act('bayo', { type: 'answer', text: 'Who has the map?' }),
      act('chi', { type: 'answer', text: '' }), act('chi', { type: 'answer', text: 'Seatbelts optional' }),
      act('dayo', { type: 'answer', text: 'I learnt on YouTube' }),
      act('ada', { type: 'vote', choice: 0 }), act('ada', { type: 'vote', choice: 1 }), act('bayo', { type: 'vote', choice: 2 }),
      act('chi', { type: 'vote', choice: 3 }), act('dayo', { type: 'vote', choice: 0 }), act('dayo', { type: 'vote', choice: 1 }),
      act('bayo', { type: 'next' }), act('ada', { type: 'next' }, true),
      act('ada', { type: 'answer', text: 'Mama put' }), act('ada', { type: 'closeAnswers' }, true),
      { sync: P('Ada', 'Bayo', 'Chi') },
    ],
  },
  {
    name: 'room-mafia', engine: 'room',
    init: { game: 'mafia', players: P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe', 'Femi', 'Gozie'), cards: [], seed: 21, options: {} },
    actions: [
      ...['ada', 'bayo', 'chi', 'dayo', 'efe', 'femi', 'gozie'].map((p) => act(p, { type: 'ready' })),
      // Everyone tries every night action on everyone; only valid ones count.
      ...['ada', 'bayo', 'chi', 'dayo', 'efe', 'femi', 'gozie'].flatMap((p) => ['gozie', 'chi', 'ada'].map((t) => act(p, { type: 'night', target: t }))),
      act('bayo', { type: 'next' }), act('ada', { type: 'next' }, true),
      ...['ada', 'bayo', 'chi', 'dayo', 'efe', 'femi', 'gozie'].map((p) => act(p, { type: 'vote', target: p === 'bayo' ? 'dayo' : 'bayo' })),
      act('ada', { type: 'next' }, true),
      { sync: P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe', 'Gozie') },
      act('ada', { type: 'endNight' }, true),
    ],
  },
  {
    name: 'avatars', engine: 'avatar',
    init: {
      seeds: ['', 'a', 'abc12345', 'f3e1c0d9', 'BCDF', 'Ünïcödé 🙂', 'player-with-a-much-longer-id-0123456789'],
      refs: ['a:fox', 'a:party', 'a:nope', 'fox', 'https://res.cloudinary.com/x/image/upload/v1/a.jpg', null, 42],
    },
  },
  {
    name: 'mask-profanity', engine: 'mask',
    init: { texts: ['What the fuck', 'sh1t happens', 'Shiiiit!', 'You are an ASS', 'classic glass assessment', 'grape juice',
      'Sussex', 'cocktail hour', 'Dickens', 'b!tch please', 'Scunthorpe', 'shiitake', 'sexy dance', 'nude beach', 'F*ck',
      'fuuuuck', 'Ünïcödé fine 🙂 ok', '$h!t', 'damn it', 'piss off', 'hello   world'] },
  },
  {
    name: 'mirror-truth-or-dare', engine: 'mirrorDeck',
    init: {
      state: { game: 'truth-or-dare', players: ['Ada', 'Bayo'], seed: 3, cards: [{ id: 't1', kind: 'truth' }, { id: 'd1', kind: 'dare' }] },
      game: { id: 'truth-or-dare', name: 'Truth or Dare', groupNames: { office: 'Truth or Task' }, config: {} },
      group: 'office',
      cards: { t1: { id: 't1', text: 'First job?', tier: 'clean', groups: ['*'], kind: 'truth' }, d1: { id: 'd1', text: 'Robot dance', tier: 'clean', groups: ['*'], kind: 'dare' } },
      extra: { headline: "Ada's turn" },
    },
    actions: [{ type: 'draw', kind: 'truth' }],
  },
  {
    name: 'mirror-verse-revealed', engine: 'mirrorDeck',
    init: {
      state: { game: 'finish-the-verse', players: [], seed: 1, cards: [{ id: 'v1' }] },
      game: { id: 'finish-the-verse', name: 'Finish the Verse', config: {} },
      group: 'church',
      cards: { v1: { id: 'v1', text: 'The LORD is my shepherd…', answer: '…I shall not want.', tier: 'clean', groups: ['church'] } },
    },
    actions: [{ type: 'draw' }, { type: 'reveal' }],
  },
];

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'cases');
mkdirSync(dir, { recursive: true });
for (const f of readdirSync(dir)) rmSync(join(dir, f));
for (const s of scenarios) {
  writeFileSync(join(dir, `${s.name}.json`), JSON.stringify({ ...s, expect: runFixture(s) }, null, 1) + '\n');
}
console.log(`wrote ${scenarios.length} fixtures`);
