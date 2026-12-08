// Ludo, Chess, Shapes, Joker, Line of Five, Funny Answers and Mafia engines.
import { describe, expect, it } from 'vitest';
import type { Card } from '../src/shared/engine/types';
import {
  LOF_BOARD, LOF_CORNERS, LUDO_HOME, buildDeck, canPlay, chess, funnyAnswers, joker, legalMoves, lineOfFive, ludo, mafia, shapes, startBoard,
  type ChessState, type LineOfFiveState, type LudoState, type MafiaState, type RoomGameDef, type SheddingState,
} from '../src/shared/engine/room';

const P = (...names: string[]) => names.map((n) => ({ id: n.toLowerCase(), name: n }));
const ctx = (players: ReturnType<typeof P>, seed = 1, options = {}, cards: Card[] = []) => ({ players, cards, seed, options });

/** Let computer players play until nobody has a move (or a safety limit). */
function botsPlay<S>(game: RoomGameDef<S>, s: S, limit = 3000): { s: S; moves: number } {
  let moves = 0;
  for (; moves < limit; moves++) {
    const who = game.actors!(s);
    if (!who.length) break;
    const a = game.bot!(s, who[0]);
    expect(a, `bot for ${who[0]} has a move`).not.toBeNull();
    const next = game.reduce(s, a, who[0], false);
    expect(next, `bot move ${JSON.stringify(a)} is legal`).not.toBe(s);
    s = next;
  }
  return { s, moves };
}

describe('ludo', () => {
  const start = (seed = 1) => ludo.init(ctx(P('Ada', 'Bayo', 'Chi', 'Dayo'), seed));

  it('seats up to four players in the four colours and starts everyone in the yard', () => {
    const s = start();
    expect(s.players).toHaveLength(4);
    expect(Object.values(s.colors).sort()).toEqual([0, 1, 2, 3]);
    for (const p of s.players) expect(s.tokens[p]).toEqual([-1, -1, -1, -1]);
    const two = ludo.init(ctx(P('Ada', 'Bayo'), 3));
    expect(Object.values(two.colors).sort()).toEqual([0, 2]); // opposite corners
  });

  it('needs a 6 to leave the yard, and a 6 earns another roll', () => {
    let s = start(2);
    const me = s.players[s.turn];
    // Hand-set the dice through the state: roll, then inspect.
    for (let i = 0; i < 200 && s.players[s.turn] === me && s.tokens[me].every((p) => p < 0); i++) {
      const before = s;
      s = ludo.reduce(s, { type: 'roll' }, me, false);
      if (before.dice === null && s.last?.from === -1) {
        expect(s.last.to).toBe(0);
        expect(s.phase).toBe('roll'); // rolled a 6: roll again
        expect(s.players[s.turn]).toBe(me);
      }
    }
    // Others can't roll out of turn.
    const other = s.players.find((p) => p !== s.players[s.turn])!;
    expect(ludo.reduce(s, { type: 'roll' }, other, false)).toBe(s);
  });

  it('captures send a token home, except on safe squares', () => {
    const s0 = start(5);
    const [a, b] = s0.players;
    // a (colour ca) at progress 5; b lands on the same square.
    const ca = s0.colors[a];
    const cb = s0.colors[b];
    const square = (ca * 13 + 5) % 52;
    const bProgress = (square - cb * 13 + 52) % 52;
    let s: LudoState = { ...s0, turn: s0.players.indexOf(b), phase: 'move', dice: 3, movable: [0],
      tokens: { ...s0.tokens, [a]: [5, -1, -1, -1], [b]: [bProgress - 3, -1, -1, -1] } };
    s = ludo.reduce(s, { type: 'move', token: 0 }, b, false);
    expect(s.tokens[a][0]).toBe(-1);
    expect(s.last!.captured).toEqual([{ player: a, token: 0 }]);
    expect(s.phase).toBe('roll'); // capture: roll again
    expect(s.players[s.turn]).toBe(b);
    // On a start square (safe) both stay.
    const safe = (cb * 13) % 52; // b's own start square
    const aOnSafe = (safe - ca * 13 + 52) % 52;
    let t: LudoState = { ...s0, turn: s0.players.indexOf(b), phase: 'move', dice: 6, movable: [0],
      tokens: { ...s0.tokens, [a]: [aOnSafe, -1, -1, -1], [b]: [-1, -1, -1, -1] } };
    t = ludo.reduce(t, { type: 'move', token: 0 }, b, false);
    expect(t.tokens[a][0]).toBe(aOnSafe);
  });

  it('needs an exact roll to reach home, and wins when all four are home', () => {
    const s0 = start(7);
    const me = s0.players[0];
    const s: LudoState = { ...s0, turn: 0, phase: 'move', dice: 3, movable: [3], tokens: { ...s0.tokens, [me]: [LUDO_HOME, LUDO_HOME, LUDO_HOME, 53] } };
    const done = ludo.reduce(s, { type: 'move', token: 3 }, me, false);
    expect(done.phase).toBe('over');
    expect(done.winner).toBe(me);
    // 54 + 3 would overshoot: not movable.
    const t = ludo.reduce({ ...s0, turn: 0, phase: 'roll', rng: 1, tokens: { ...s0.tokens, [me]: [54, -1, -1, -1] } }, { type: 'roll' }, me, false);
    if (t.dice! > 2) expect(t.tokens[me][0]).toBe(54);
  });

  it('computer players finish a whole game', () => {
    for (const seed of [1, 2, 3]) {
      const { s } = botsPlay(ludo, start(seed), 5000);
      expect(s.phase).toBe('over');
      expect(s.winner).not.toBeNull();
      expect(s.tokens[s.winner!].every((p) => p === LUDO_HOME)).toBe(true);
    }
  });

  it('carries on when a player leaves, and ends when one is left', () => {
    let s = start(9);
    const leaver = s.players[s.turn];
    s = ludo.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo').filter((p) => p.id !== leaver));
    expect(s.players).not.toContain(leaver);
    expect(s.phase).toBe('roll');
    s = ludo.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo').filter((p) => p.id === s.players[0]));
    expect(s.phase).toBe('over');
  });
});

describe('chess', () => {
  const start = () => chess.init(ctx(P('Ada', 'Bayo'), 4));
  const sq = (name: string) => 'abcdefgh'.indexOf(name[0]) + (Number(name[1]) - 1) * 8;
  const mv = (s: ChessState, from: string, to: string, promo?: string) =>
    chess.reduce(s, { type: 'move', from: sq(from), to: sq(to), promo }, s.turn === 'w' ? s.white : s.black, false);

  it('starts with 20 legal moves and only the side to move can play', () => {
    const s = start();
    expect(legalMoves({ board: startBoard(), turn: 'w', castling: 'KQkq', ep: -1 })).toHaveLength(20);
    expect(chess.reduce(s, { type: 'move', from: sq('e7'), to: sq('e5') }, s.black, false)).toBe(s);
    expect(chess.reduce(s, { type: 'move', from: sq('e2'), to: sq('e5') }, s.white, false)).toBe(s);
    const v = chess.view(s, s.white) as any;
    expect(v.myColor).toBe('w');
    expect(v.moves).toHaveLength(20);
    expect((chess.view(s, s.black) as any).moves).toHaveLength(0);
  });

  it("plays Scholar's mate", () => {
    let s = start();
    for (const [f, t] of [['e2', 'e4'], ['e7', 'e5'], ['f1', 'c4'], ['b8', 'c6'], ['d1', 'h5'], ['g8', 'f6'], ['h5', 'f7']]) s = mv(s, f, t);
    expect(s.status).toBe('checkmate');
    expect(s.winner).toBe(s.white);
    expect(s.history).toEqual(['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
  });

  it('castles, takes en passant and promotes', () => {
    let s = start();
    for (const [f, t] of [['e2', 'e4'], ['a7', 'a6'], ['g1', 'f3'], ['a6', 'a5'], ['f1', 'e2'], ['a5', 'a4'], ['e1', 'g1'], ['h7', 'h6']]) s = mv(s, f, t);
    expect(s.board[sq('g1')]).toBe('wK');
    expect(s.board[sq('f1')]).toBe('wR');
    expect(s.history.at(-2)).toBe('O-O');
    expect(s.castling).toBe('kq');
    // En passant: b-pawn two squares next to a4 pawn.
    s = mv(s, 'b2', 'b4');
    s = mv(s, 'a4', 'b3');
    expect(s.board[sq('b4')]).toBe('');
    expect(s.history.at(-1)).toBe('axb3');
    // Promotion: clear a path and push.
    const p: ChessState = { ...start(), board: Object.assign(Array(64).fill(''), { [sq('e1')]: 'wK', [sq('e8')]: 'bK', [sq('a7')]: 'wP' }), castling: '' };
    const promoted = chess.reduce(p, { type: 'move', from: sq('a7'), to: sq('a8'), promo: 'n' }, p.white, false);
    expect(promoted.board[sq('a8')]).toBe('wN');
    expect(promoted.history).toEqual(['a8=N']);
  });

  it('spots stalemate and bare-kings draws, and allows resigning', () => {
    const base = start();
    // Black king a8, white queen c7, white king c6: black to move, no moves, not in check.
    const stale: ChessState = { ...base, turn: 'w', castling: '',
      board: Object.assign(Array(64).fill(''), { [sq('a8')]: 'bK', [sq('c5')]: 'wQ', [sq('b6')]: 'wK' }) };
    const after = chess.reduce(stale, { type: 'move', from: sq('c5'), to: sq('c7') }, base.white, false);
    expect(after.status).toBe('stalemate');
    const bare: ChessState = { ...base, castling: '', board: Object.assign(Array(64).fill(''), { [sq('e1')]: 'wK', [sq('e8')]: 'bK', [sq('c1')]: 'wB', [sq('e3')]: 'bR' }) };
    const traded = chess.reduce(bare, { type: 'move', from: sq('c1'), to: sq('e3') }, base.white, false);
    expect(traded.status).toBe('draw');
    expect(traded.drawReason).toBe('material');
    const resigned = chess.reduce(base, { type: 'resign' }, base.black, false);
    expect(resigned).toMatchObject({ status: 'resigned', winner: base.white });
  });

  it('the computer takes a free queen and finds mate in one', () => {
    const base = start();
    const free: ChessState = { ...base, turn: 'b', castling: '',
      board: Object.assign(Array(64).fill(''), { [sq('e1')]: 'wK', [sq('e8')]: 'bK', [sq('d4')]: 'wQ', [sq('d8')]: 'bR' }) };
    expect(chess.bot!(free, base.black)).toEqual({ type: 'move', from: sq('d8'), to: sq('d4') });
    const mateIn1: ChessState = { ...base, turn: 'w', castling: '',
      board: Object.assign(Array(64).fill(''), { [sq('g1')]: 'wK', [sq('a1')]: 'wR', [sq('g8')]: 'bK', [sq('f7')]: 'bP', [sq('g7')]: 'bP', [sq('h7')]: 'bP' }) };
    expect(chess.bot!(mateIn1, base.white)).toEqual({ type: 'move', from: sq('a1'), to: sq('a8') });
  });

  it('two computers play legal chess to the end (or 300 plies)', () => {
    const { s, moves } = botsPlay(chess, start(), 300);
    expect(moves).toBeGreaterThan(10);
    expect(s.history.length).toBe(moves);
  }, 60_000);

  it('rematch swaps colours; leaving hands the win to whoever stayed', () => {
    let s = chess.reduce(start(), { type: 'resign' }, start().white, false);
    const again = chess.reduce(s, { type: 'rematch' }, 'ada', true);
    expect(again.white).toBe(s.black);
    expect(again.status).toBe('playing');
    s = chess.syncPlayers(start(), P('Ada', 'Bayo').filter((p) => p.id === start().white));
    expect(s).toMatchObject({ status: 'left', winner: start().white });
  });
});

describe('shapes and joker', () => {
  it('builds the right packs', () => {
    expect(buildDeck('shapes')).toHaveLength(54);
    expect(buildDeck('shapes').filter((c) => c === 'whot:20')).toHaveLength(5);
    expect(buildDeck('joker')).toHaveLength(54);
    expect(new Set(buildDeck('joker')).size).toBe(53);
  });

  it('deals hands, hides them from others, and starts on an ordinary card', () => {
    const s = shapes.init(ctx(P('Ada', 'Bayo', 'Chi'), 5));
    for (const p of s.players) expect(s.hands[p]).toHaveLength(5);
    expect(s.pile).toHaveLength(1);
    expect(['1', '2', '5', '8', '14', '20']).not.toContain(s.pile[0].split(':')[1]);
    const v = shapes.view(s, 'ada') as any;
    expect(v.hand).toEqual(s.hands.ada);
    expect(JSON.stringify(v)).not.toContain(JSON.stringify(s.hands.bayo));
    expect(v.counts).toEqual({ ada: 5, bayo: 5, chi: 5 });
    expect((joker.init(ctx(P('Ada', 'Bayo'), 5)) as SheddingState).hands.ada).toHaveLength(7);
  });

  it('pick two stacks, and a whot needs a shape called', () => {
    const s0 = shapes.init(ctx(P('Ada', 'Bayo', 'Chi'), 6));
    const [a, b, c] = s0.players;
    let s: SheddingState = { ...s0, turn: 0, pile: ['circle:7'], hands: { [a]: ['circle:2', 'whot:20'], [b]: ['star:2', 'cross:3'], [c]: ['square:9'] } };
    s = shapes.reduce(s, { type: 'play', card: 'circle:2' }, a, false);
    expect(s.pending).toEqual({ count: 2, num: 2 });
    expect(canPlay(s, 'cross:3')).toBe(false);
    s = shapes.reduce(s, { type: 'play', card: 'star:2' }, b, false);
    expect(s.pending).toEqual({ count: 4, num: 2 });
    s = shapes.reduce(s, { type: 'draw' }, c, false);
    expect(s.hands[c]).toHaveLength(5);
    expect(s.pending).toBeNull();
    expect(s.players[s.turn]).toBe(a);
    // A whot without a shape called is refused; with one, the next card must match it.
    expect(shapes.reduce(s, { type: 'play', card: 'whot:20' }, a, false)).toBe(s);
    s = shapes.reduce(s, { type: 'play', card: 'whot:20', call: 'square' }, a, false);
    expect(s.phase).toBe('over'); // that was Ada's last card
    expect(s.winner).toBe(a);
  });

  it('hold on plays again, suspension skips, general market makes everyone pick', () => {
    const s0 = shapes.init(ctx(P('Ada', 'Bayo', 'Chi'), 8));
    const [a, b, c] = s0.players;
    let s: SheddingState = { ...s0, turn: 0, pile: ['circle:7'], hands: { [a]: ['circle:1', 'circle:8', 'circle:14', 'cross:3'], [b]: ['star:3'], [c]: ['square:3'] } };
    s = shapes.reduce(s, { type: 'play', card: 'circle:1' }, a, false);
    expect(s.players[s.turn]).toBe(a);
    s = shapes.reduce(s, { type: 'play', card: 'circle:14' }, a, false);
    expect(s.hands[b]).toHaveLength(2);
    expect(s.hands[c]).toHaveLength(2);
    expect(s.players[s.turn]).toBe(a);
    s = shapes.reduce(s, { type: 'play', card: 'circle:8' }, a, false);
    expect(s.players[s.turn]).toBe(c); // Bayo is suspended
  });

  it('shapes: when the market runs out the smallest hand wins (stars count double)', () => {
    const s0 = shapes.init(ctx(P('Ada', 'Bayo'), 9));
    const [a, b] = s0.players;
    const s: SheddingState = { ...s0, turn: 0, market: [], pile: ['circle:7'], hands: { [a]: ['star:4', 'cross:2'], [b]: ['square:5', 'triangle:3', 'cross:1'] } };
    const over = shapes.reduce(s, { type: 'draw' }, a, false);
    expect(over.phase).toBe('over');
    expect(over.points).toEqual({ [a]: 10, [b]: 9 });
    expect(over.winner).toBe(b);
  });

  it('joker: jokers and aces are wild, 8 skips, the pile reshuffles when the deck is empty', () => {
    const s0 = joker.init(ctx(P('Ada', 'Bayo', 'Chi'), 10));
    const [a, b, c] = s0.players;
    let s: SheddingState = { ...s0, turn: 0, market: [], pile: ['heart:4', 'club:9', 'spade:3'], hands: { [a]: ['joker:0', 'spade:8'], [b]: ['club:5'], [c]: ['heart:6'] } };
    s = joker.reduce(s, { type: 'play', card: 'spade:8' }, a, false);
    expect(s.players[s.turn]).toBe(c);
    s = joker.reduce(s, { type: 'draw' }, c, false);
    expect(s.hands[c]).toHaveLength(2); // drew from the reshuffled pile
    expect(s.pile).toEqual(['spade:8']);
    expect(canPlay({ ...s, called: null }, 'joker:0')).toBe(true);
  });

  it('computer players finish whole games of both, with 2 to 6 players', () => {
    for (const [game, n] of [[shapes, 2], [shapes, 4], [shapes, 6], [joker, 2], [joker, 3], [joker, 6]] as const) {
      const names = ['Ada', 'Bayo', 'Chi', 'Dayo', 'Efe', 'Femi'].slice(0, n);
      for (const seed of [1, 2]) {
        const { s } = botsPlay(game, game.init(ctx(P(...names), seed)), 4000);
        expect(s.phase, `${game.id} ${n} players seed ${seed}`).toBe('over');
        expect(s.winner).not.toBeNull();
      }
    }
  });
});

describe('line of five', () => {
  it('lays out both packs (no jacks) twice with four free corners', () => {
    expect(LOF_BOARD).toHaveLength(100);
    for (const c of LOF_CORNERS) expect(LOF_BOARD[c]).toBe('');
    const counts = new Map<string, number>();
    for (const c of LOF_BOARD) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect(counts.size).toBe(48);
    expect([...counts.values()].every((n) => n === 2)).toBe(true);
    expect(LOF_BOARD.some((c) => c.startsWith('J'))).toBe(false);
  });

  it('makes teams and deals hands', () => {
    const two = lineOfFive.init(ctx(P('A', 'B'), 1));
    expect(two).toMatchObject({ teams: 2, need: 2 });
    expect(two.hands.a).toHaveLength(7);
    const four = lineOfFive.init(ctx(P('A', 'B', 'C', 'D'), 1));
    expect(four.teams).toBe(2);
    expect(Object.values(four.teamOf).filter((t) => t === 0)).toHaveLength(2);
    const three = lineOfFive.init(ctx(P('A', 'B', 'C'), 1));
    expect(three).toMatchObject({ teams: 3, need: 1 });
  });

  it('places chips, removes with one-eyed jacks, and scores a line of five (corners count)', () => {
    const s0 = lineOfFive.init(ctx(P('A', 'B'), 2));
    const [a, b] = s0.players;
    const ta = s0.teamOf[a];
    // Row 0: corner at 0, then cells 1–4.
    const chips = Array(100).fill(-1);
    for (const c of [1, 2, 3]) chips[c] = ta;
    let s: LineOfFiveState = { ...s0, turn: 0, chips, hands: { ...s0.hands, [a]: ['JD', ...s0.hands[a].slice(1)], [b]: ['JS', ...s0.hands[b].slice(1)] } };
    s = lineOfFive.reduce(s, { type: 'play', card: 'JD', cell: 4 }, a, false);
    expect(s.lines).toEqual([{ team: ta, cells: [0, 1, 2, 3, 4] }]);
    // Chips in a finished line can't be removed.
    expect(lineOfFive.reduce(s, { type: 'play', card: 'JS', cell: 2 }, b, false)).toBe(s);
    // A regular card only fits its own squares.
    const card = s.hands[b].find((c) => !c.startsWith('J'))!;
    const spot = LOF_BOARD.findIndex((c, i) => c === card && s.chips[i] < 0);
    const wrong = LOF_BOARD.findIndex((c, i) => c && c !== card && s.chips[i] < 0);
    expect(lineOfFive.reduce(s, { type: 'play', card, cell: wrong }, b, false)).toBe(s);
    const played = lineOfFive.reduce(s, { type: 'play', card, cell: spot }, b, false);
    expect(played.chips[spot]).toBe(s.teamOf[b]);
    expect(played.hands[b]).toHaveLength(s.hands[b].length); // drew a replacement
  });

  it('computer players finish whole games with 2, 3 and 4 players', () => {
    for (const names of [['A', 'B'], ['A', 'B', 'C'], ['A', 'B', 'C', 'D']]) {
      const { s, moves } = botsPlay(lineOfFive, lineOfFive.init(ctx(P(...names), 3)), 3000);
      expect(s.phase, `${names.length} players after ${moves} moves`).toBe('over');
      if (s.ending === 'lines') expect(s.lines.filter((l) => l.team === s.winner).length).toBeGreaterThanOrEqual(s.need);
    }
  }, 60_000);

  it('a full board ends the game: most lines, then the longest row', () => {
    const s0 = lineOfFive.init(ctx(P('A', 'B'), 4));
    const [a, b] = s0.players;
    const card = s0.hands[a].find((c) => !c.startsWith('J'))!;
    const spot = LOF_BOARD.indexOf(card);
    // Fill every square but one with a checkerboard nobody can line up.
    const chips = LOF_BOARD.map((_, i) => (LOF_CORNERS.includes(i) || i === spot ? -1 : (i + Math.floor(i / 10)) % 2));
    chips[1] = s0.teamOf[b];
    const s: LineOfFiveState = { ...s0, turn: 0, chips };
    const end = lineOfFive.reduce(s, { type: 'play', card, cell: spot }, a, false);
    expect(end.phase).toBe('over');
    expect(end.ending).toBe('full');
  });
});

describe('funny answers', () => {
  const prompts = ['The worst thing to say at a wedding', 'A terrible name for a restaurant'].map((text) => ({ id: text, text, tier: 'clean' as const, groups: ['*' as const] }));
  it('answers, anonymous votes (never your own), and points', () => {
    let s = funnyAnswers.init(ctx(P('Ada', 'Bayo', 'Chi'), 1, { rounds: 2 }, prompts));
    expect(s.phase).toBe('answer');
    s = funnyAnswers.reduce(s, { type: 'answer', text: ' I do… not ' }, 'ada', false);
    s = funnyAnswers.reduce(s, { type: 'answer', text: 'Jollof wars' }, 'bayo', false);
    s = funnyAnswers.reduce(s, { type: 'answer', text: 'Free food!' }, 'chi', false);
    expect(s.phase).toBe('vote');
    const v = funnyAnswers.view(s, 'ada') as any;
    expect(v.answers.map((x: any) => x.author)).toEqual([null, null, null]);
    const mine = v.answers.find((x: any) => x.mine).choice;
    expect(funnyAnswers.reduce(s, { type: 'vote', choice: mine }, 'ada', false)).toBe(s);
    const bayoChoice = s.shown.indexOf('bayo');
    const chiChoice = s.shown.indexOf('chi');
    s = funnyAnswers.reduce(s, { type: 'vote', choice: bayoChoice }, 'ada', false);
    s = funnyAnswers.reduce(s, { type: 'vote', choice: bayoChoice }, 'chi', false);
    s = funnyAnswers.reduce(s, { type: 'vote', choice: chiChoice }, 'bayo', false);
    expect(s.phase).toBe('reveal');
    expect(s.gained).toEqual({ ada: 0, bayo: 300, chi: 100 });
    s = funnyAnswers.reduce(s, { type: 'next' }, 'ada', true);
    expect(s.round).toBe(2);
    s = funnyAnswers.reduce(s, { type: 'closeAnswers' }, 'ada', true); // nobody answered: ignored
    expect(s.phase).toBe('answer');
  });
});

describe('mafia', () => {
  const names = ['Ada', 'Bayo', 'Chi', 'Dayo', 'Efe', 'Femi', 'Gozie'];
  const start = (seed = 1) => mafia.init(ctx(P(...names), seed));
  const who = (s: MafiaState, role: string) => s.players.filter((p) => s.roles[p] === role);

  it('deals roles and keeps them secret', () => {
    const s = start();
    expect(who(s, 'mafia')).toHaveLength(2);
    expect(who(s, 'doctor')).toHaveLength(1);
    expect(who(s, 'detective')).toHaveLength(1);
    const villager = who(s, 'villager')[0];
    const v = mafia.view(s, villager) as any;
    expect(Object.keys(v.roles)).toEqual([villager]);
    const m = mafia.view(s, who(s, 'mafia')[0]) as any;
    expect(Object.keys(m.roles).sort()).toEqual(who(s, 'mafia').sort());
  });

  it('runs a night and a day, and the village can win', () => {
    let s = start(2);
    for (const p of s.players) s = mafia.reduce(s, { type: 'ready' }, p, false);
    expect(s.phase).toBe('night');
    const [m1, m2] = who(s, 'mafia');
    const victim = who(s, 'villager')[0];
    const doc = who(s, 'doctor')[0];
    const det = who(s, 'detective')[0];
    s = mafia.reduce(s, { type: 'night', target: m2 }, m1, false); // can't kill your own
    expect(s.kills).toEqual({});
    s = mafia.reduce(s, { type: 'night', target: victim }, m1, false);
    s = mafia.reduce(s, { type: 'night', target: victim }, m2, false);
    s = mafia.reduce(s, { type: 'night', target: det }, doc, false);
    expect((mafia.view(s, victim) as any).waiting).toBe(1);
    s = mafia.reduce(s, { type: 'night', target: m1 }, det, false);
    expect(s.phase).toBe('morning');
    expect(s.killed).toBe(victim);
    expect((mafia.view(s, det) as any).checks).toEqual([{ target: m1, mafia: true }]);
    expect((mafia.view(s, doc) as any).checks).toEqual([]);
    s = mafia.reduce(s, { type: 'next' }, 'ada', true);
    expect(s.phase).toBe('day');
    for (const p of s.alive) s = mafia.reduce(s, { type: 'vote', target: p === m1 ? m2 : m1 }, p, false);
    expect(s.phase).toBe('verdict');
    expect(s.eliminated).toBe(m1);
    expect((mafia.view(s, victim) as any).roles[m1]).toBe('mafia'); // revealed when out
    s = mafia.reduce(s, { type: 'next' }, 'ada', true);
    // Night 2: the doctor saves the target.
    const target = who(s, 'villager').find((p) => s.alive.includes(p))!;
    s = mafia.reduce(s, { type: 'night', target }, m2, false);
    s = mafia.reduce(s, { type: 'night', target }, doc, false);
    s = mafia.reduce(s, { type: 'night', target: m2 }, det, false);
    expect(s).toMatchObject({ phase: 'morning', killed: null, saved: true });
    s = mafia.reduce(s, { type: 'next' }, 'ada', true);
    for (const p of s.alive) s = mafia.reduce(s, { type: 'vote', target: p === m2 ? doc : m2 }, p, false);
    expect(s).toMatchObject({ phase: 'over', winner: 'village' });
  });

  it('the mafia win once they match the village', () => {
    let s = mafia.init(ctx(P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe'), 3));
    const m = who(s, 'mafia')[0];
    const others = s.players.filter((p) => p !== m);
    s = mafia.syncPlayers(s, P('Ada', 'Bayo', 'Chi', 'Dayo', 'Efe').filter((p) => p.id === m || p.id === others[0]));
    expect(s).toMatchObject({ phase: 'over', winner: 'mafia' });
  });
});
