// Regenerates fixtures/cases/*.json from the scenarios below using the TS
// engine as the reference. Run after an intentional engine change, then make
// the Dart port pass `flutter test test/parity_test.dart`.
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
