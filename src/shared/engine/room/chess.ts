// Chess with the full rules: castling, en passant, promotion, check, mate,
// stalemate, 50-move rule, threefold repetition and bare-kings draws.
// Squares are 0–63: index = rank * 8 + file, a1 = 0, h8 = 63.
// The computer looks two moves ahead. Mobile port: lib/engine/room/chess.dart.
import { randInt, shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids } from './types';

export type ChessColor = 'w' | 'b';
export type ChessStatus = 'playing' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'left';
export interface ChessMove { from: number; to: number; promo?: 'q' | 'r' | 'b' | 'n' }

export interface ChessState {
  roster: string[];
  white: string;
  black: string;
  /** 64 squares: '' or colour + piece, e.g. 'wK', 'bP'. */
  board: string[];
  turn: ChessColor;
  /** Castling still allowed: any of 'K', 'Q' (white), 'k', 'q' (black). */
  castling: string;
  /** Square a pawn just skipped over (capturable en passant), or -1. */
  ep: number;
  halfmove: number;
  status: ChessStatus;
  winner: string | null;
  /** Why a draw happened: 'fifty', 'repetition', 'material', 'agreed'. */
  drawReason: string | null;
  drawOffer: string | null;
  history: string[];
  positions: string[];
  last: ChessMove | null;
  games: number;
  rng: number;
}

export type ChessAction =
  | { type: 'move'; from: number; to: number; promo?: string }
  | { type: 'resign' }
  | { type: 'offerDraw' }
  | { type: 'acceptDraw' }
  | { type: 'rematch' };

const START = 'RNBQKBNR';
export function startBoard(): string[] {
  const b: string[] = Array(64).fill('');
  for (let f = 0; f < 8; f++) {
    b[f] = 'w' + START[f];
    b[8 + f] = 'wP';
    b[48 + f] = 'bP';
    b[56 + f] = 'b' + START[f];
  }
  return b;
}

const fileOf = (sq: number) => sq % 8;
const rankOf = (sq: number) => Math.floor(sq / 8);
const other = (c: ChessColor): ChessColor => (c === 'w' ? 'b' : 'w');
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const BISHOP_DIRS = [[1, 1], [-1, 1], [-1, -1], [1, -1]];

function at(f: number, r: number): number {
  return f >= 0 && f < 8 && r >= 0 && r < 8 ? r * 8 + f : -1;
}

/** Is `sq` attacked by any piece of colour `by`? */
export function attacked(board: string[], sq: number, by: ChessColor): boolean {
  const f = fileOf(sq);
  const r = rankOf(sq);
  const pawnDir = by === 'w' ? -1 : 1; // attacking pawns sit one rank "behind" the square
  for (const df of [-1, 1]) {
    const s = at(f + df, r + pawnDir);
    if (s >= 0 && board[s] === by + 'P') return true;
  }
  for (const [df, dr] of KNIGHT) {
    const s = at(f + df, r + dr);
    if (s >= 0 && board[s] === by + 'N') return true;
  }
  for (const [df, dr] of KING) {
    const s = at(f + df, r + dr);
    if (s >= 0 && board[s] === by + 'K') return true;
  }
  for (const [dirs, pieces] of [[ROOK_DIRS, 'RQ'], [BISHOP_DIRS, 'BQ']] as const) {
    for (const [df, dr] of dirs) {
      let nf = f + df;
      let nr = r + dr;
      for (;;) {
        const s = at(nf, nr);
        if (s < 0) break;
        const p = board[s];
        if (p) {
          if (p[0] === by && pieces.includes(p[1])) return true;
          break;
        }
        nf += df;
        nr += dr;
      }
    }
  }
  return false;
}

const kingSquare = (board: string[], c: ChessColor) => board.indexOf(c + 'K');
export const inCheck = (board: string[], c: ChessColor) => attacked(board, kingSquare(board, c), other(c));

interface Pos { board: string[]; turn: ChessColor; castling: string; ep: number }

/** Moves that obey piece rules, before checking the king is safe. */
function pseudoMoves(p: Pos): ChessMove[] {
  const { board, turn, ep } = p;
  const out: ChessMove[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const piece = board[sq];
    if (!piece || piece[0] !== turn) continue;
    const f = fileOf(sq);
    const r = rankOf(sq);
    const kind = piece[1];
    const add = (to: number) => {
      const target = board[to];
      if (target && target[0] === turn) return false;
      out.push({ from: sq, to });
      return !target;
    };
    if (kind === 'P') {
      const dir = turn === 'w' ? 1 : -1;
      const startRank = turn === 'w' ? 1 : 6;
      const lastRank = turn === 'w' ? 7 : 0;
      const pushPawn = (to: number) => {
        if (rankOf(to) === lastRank) for (const promo of ['q', 'r', 'b', 'n'] as const) out.push({ from: sq, to, promo });
        else out.push({ from: sq, to });
      };
      const one = at(f, r + dir);
      if (one >= 0 && !board[one]) {
        pushPawn(one);
        const two = at(f, r + 2 * dir);
        if (r === startRank && !board[two]) out.push({ from: sq, to: two });
      }
      for (const df of [-1, 1]) {
        const cap = at(f + df, r + dir);
        if (cap < 0) continue;
        if ((board[cap] && board[cap][0] !== turn) || cap === ep) pushPawn(cap);
      }
    } else if (kind === 'N' || kind === 'K') {
      for (const [df, dr] of kind === 'N' ? KNIGHT : KING) {
        const to = at(f + df, r + dr);
        if (to >= 0) add(to);
      }
      if (kind === 'K') {
        const home = turn === 'w' ? 4 : 60;
        const [kSide, qSide] = turn === 'w' ? ['K', 'Q'] : ['k', 'q'];
        const enemy = other(turn);
        if (sq === home && !attacked(board, home, enemy)) {
          if (p.castling.includes(kSide) && !board[home + 1] && !board[home + 2] && board[home + 3] === turn + 'R' &&
            !attacked(board, home + 1, enemy) && !attacked(board, home + 2, enemy)) out.push({ from: home, to: home + 2 });
          if (p.castling.includes(qSide) && !board[home - 1] && !board[home - 2] && !board[home - 3] && board[home - 4] === turn + 'R' &&
            !attacked(board, home - 1, enemy) && !attacked(board, home - 2, enemy)) out.push({ from: home, to: home - 2 });
        }
      }
    } else {
      const dirs = kind === 'R' ? ROOK_DIRS : kind === 'B' ? BISHOP_DIRS : [...ROOK_DIRS, ...BISHOP_DIRS];
      for (const [df, dr] of dirs) {
        let nf = f + df;
        let nr = r + dr;
        for (;;) {
          const to = at(nf, nr);
          if (to < 0 || !add(to)) break;
          nf += df;
          nr += dr;
        }
      }
    }
  }
  return out;
}

/** The position after a move (no legality check). */
function play(p: Pos, m: ChessMove): Pos {
  const board = p.board.slice();
  const piece = board[m.from];
  const kind = piece[1];
  let castling = p.castling;
  let ep = -1;
  if (kind === 'P' && m.to === p.ep) board[m.to + (p.turn === 'w' ? -8 : 8)] = ''; // en passant capture
  if (kind === 'P' && Math.abs(m.to - m.from) === 16) ep = (m.from + m.to) / 2;
  if (kind === 'K' && Math.abs(m.to - m.from) === 2) {
    const kingSide = m.to > m.from;
    const rookFrom = kingSide ? m.from + 3 : m.from - 4;
    const rookTo = kingSide ? m.from + 1 : m.from - 1;
    board[rookTo] = board[rookFrom];
    board[rookFrom] = '';
  }
  board[m.to] = kind === 'P' && (rankOf(m.to) === 7 || rankOf(m.to) === 0) ? p.turn + (m.promo ?? 'q').toUpperCase() : piece;
  board[m.from] = '';
  if (kind === 'K') castling = castling.replace(p.turn === 'w' ? /[KQ]/g : /[kq]/g, '');
  for (const [sq, right] of [[0, 'Q'], [7, 'K'], [56, 'q'], [63, 'k']] as const) {
    if (m.from === sq || m.to === sq) castling = castling.replace(right, '');
  }
  return { board, turn: other(p.turn), castling, ep };
}

export function legalMoves(p: Pos): ChessMove[] {
  return pseudoMoves(p).filter((m) => !inCheck(play(p, m).board, p.turn));
}

const posKey = (p: Pos) => `${p.board.join(',')}|${p.turn}|${p.castling}|${p.ep}`;

function bareMaterial(board: string[]): boolean {
  const rest = board.filter((x) => x && x[1] !== 'K');
  return rest.length === 0 || (rest.length === 1 && (rest[0][1] === 'B' || rest[0][1] === 'N'));
}

/** Short algebraic notation, e.g. Nf3, exd5, O-O, e8=Q+, Qh5#. */
function san(p: Pos, m: ChessMove, next: Pos): string {
  const piece = p.board[m.from];
  const kind = piece[1];
  const sqName = (sq: number) => 'abcdefgh'[fileOf(sq)] + (rankOf(sq) + 1);
  const capture = !!p.board[m.to] || (kind === 'P' && m.to === p.ep);
  let s: string;
  if (kind === 'K' && Math.abs(m.to - m.from) === 2) s = m.to > m.from ? 'O-O' : 'O-O-O';
  else if (kind === 'P') s = (capture ? 'abcdefgh'[fileOf(m.from)] + 'x' : '') + sqName(m.to) + (m.promo || rankOf(m.to) % 7 === 0 ? '=' + (m.promo ?? 'q').toUpperCase() : '');
  else {
    const rivals = legalMoves(p).filter((o) => o.to === m.to && o.from !== m.from && p.board[o.from] === piece);
    let dis = '';
    if (rivals.length) {
      if (rivals.every((o) => fileOf(o.from) !== fileOf(m.from))) dis = 'abcdefgh'[fileOf(m.from)];
      else if (rivals.every((o) => rankOf(o.from) !== rankOf(m.from))) dis = String(rankOf(m.from) + 1);
      else dis = sqName(m.from);
    }
    s = kind + dis + (capture ? 'x' : '') + sqName(m.to);
  }
  if (inCheck(next.board, next.turn)) s += legalMoves(next).length ? '+' : '#';
  return s;
}

const pos = (s: ChessState): Pos => ({ board: s.board, turn: s.turn, castling: s.castling, ep: s.ep });
const playerOf = (s: ChessState, c: ChessColor) => (c === 'w' ? s.white : s.black);
const colorOf = (s: ChessState, id: string): ChessColor | null => (id === s.white ? 'w' : id === s.black ? 'b' : null);

function newGame(s: { roster: string[]; games: number; rng: number }, white: string, black: string): ChessState {
  const p: Pos = { board: startBoard(), turn: 'w', castling: 'KQkq', ep: -1 };
  return {
    ...s, white, black, ...p, halfmove: 0, status: 'playing', winner: null, drawReason: null, drawOffer: null,
    history: [], positions: [posKey(p)], last: null,
  };
}

// ── Computer player ────────────────────────────────────────────────────────
const VALUE: Record<string, number> = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
/** Centre bonus for knights/bishops/pawns, by distance from the middle. */
function placeBonus(kind: string, sq: number, color: ChessColor): number {
  const f = fileOf(sq);
  const r = rankOf(sq);
  const centre = 6 - (Math.abs(2 * f - 7) + Math.abs(2 * r - 7)) / 2; // 0 at corners, 6 in the middle
  if (kind === 'N' || kind === 'B') return Math.round(centre * 4);
  if (kind === 'P') return (color === 'w' ? r : 7 - r) * 6 + (f >= 2 && f <= 5 ? 4 : 0);
  return 0;
}

/** Score from `turn`'s point of view. */
function evaluate(p: Pos): number {
  let score = 0;
  for (let sq = 0; sq < 64; sq++) {
    const piece = p.board[sq];
    if (!piece) continue;
    const v = VALUE[piece[1]] + placeBonus(piece[1], sq, piece[0] as ChessColor);
    score += piece[0] === p.turn ? v : -v;
  }
  return score;
}

const MATE = 100000;
function negamax(p: Pos, depth: number, alpha: number, beta: number, ply: number): number {
  if (depth === 0) return evaluate(p);
  const moves = legalMoves(p);
  if (!moves.length) return inCheck(p.board, p.turn) ? -MATE + ply : 0;
  let best = -MATE * 2;
  for (const m of moves) {
    const v = -negamax(play(p, m), depth - 1, -beta, -alpha, ply + 1);
    if (v > best) best = v;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return best;
}

export function bestMove(p: Pos, rng: number, depth = 2): ChessMove | null {
  const moves = legalMoves(p);
  if (!moves.length) return null;
  const scored = moves.map((m) => ({ m, v: -negamax(play(p, m), depth - 1, -MATE * 2, MATE * 2, 1) }));
  const top = Math.max(...scored.map((x) => x.v));
  // Equal-best moves: pick one with the game's random state, so games differ.
  const best = scored.filter((x) => x.v === top);
  return best[randInt(rng, best.length).value].m;
}

export const chess: RoomGameDef<ChessState, ChessAction> = {
  id: 'chess',
  minPlayers: 2,
  participants: (s) => [s.white, s.black],
  maxPlayers: 2,

  init(ctx: RoomCtx): ChessState {
    const roster = ids(ctx.players);
    const order = shuffle(roster.slice(0, 2), ctx.seed);
    return newGame({ roster, games: 1, rng: order.state }, order.items[0], order.items[1]);
  },

  reduce(s, a, by, isHost) {
    if (a.type === 'rematch') {
      if (!isHost || s.status === 'playing') return s;
      // Same two swap colours if both are still here; otherwise the first two in the room.
      const both = s.roster.includes(s.white) && s.roster.includes(s.black);
      const [white, black] = both ? [s.black, s.white] : s.roster.slice(0, 2);
      if (!white || !black) return s;
      return newGame({ roster: s.roster, games: s.games + 1, rng: s.rng }, white, black);
    }
    const me = colorOf(s, by);
    if (s.status !== 'playing' || !me) return s;
    switch (a.type) {
      case 'resign':
        return { ...s, status: 'resigned', winner: playerOf(s, other(me)), drawOffer: null };
      case 'offerDraw':
        return s.drawOffer ? s : { ...s, drawOffer: by };
      case 'acceptDraw':
        return s.drawOffer && s.drawOffer !== by ? { ...s, status: 'draw', drawReason: 'agreed', drawOffer: null } : s;
      case 'move': {
        if (me !== s.turn) return s;
        const p = pos(s);
        const promo = (['q', 'r', 'b', 'n'] as const).find((x) => x === a.promo);
        const move = legalMoves(p).find((m) => m.from === a.from && m.to === a.to && (m.promo === undefined || m.promo === (promo ?? 'q')));
        if (!move) return s;
        const next = play(p, move);
        const notation = san(p, move, next);
        const key = posKey(next);
        const positions = [...s.positions, key];
        const capture = !!p.board[move.to] || (p.board[move.from][1] === 'P' && move.to === p.ep);
        const halfmove = p.board[move.from][1] === 'P' || capture ? 0 : s.halfmove + 1;
        let status: ChessStatus = 'playing';
        let winner: string | null = null;
        let drawReason: string | null = null;
        if (!legalMoves(next).length) {
          if (inCheck(next.board, next.turn)) {
            status = 'checkmate';
            winner = by;
          } else status = 'stalemate';
        } else if (halfmove >= 100) [status, drawReason] = ['draw', 'fifty'];
        else if (positions.filter((k) => k === key).length >= 3) [status, drawReason] = ['draw', 'repetition'];
        else if (bareMaterial(next.board)) [status, drawReason] = ['draw', 'material'];
        return {
          ...s, ...next, halfmove, status, winner, drawReason, drawOffer: null,
          history: [...s.history, notation], positions, last: { from: move.from, to: move.to, ...(move.promo ? { promo: move.promo } : {}) },
          rng: randInt(s.rng, 2).state,
        };
      }
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    let next: ChessState = { ...s, roster };
    if (s.status === 'playing' && (!roster.includes(s.white) || !roster.includes(s.black))) {
      const stayed = roster.includes(s.white) ? s.white : roster.includes(s.black) ? s.black : null;
      next = { ...next, status: 'left', winner: stayed, drawOffer: null };
    }
    return next;
  },

  actors: (s) => (s.status === 'playing' ? [playerOf(s, s.turn)] : []),

  bot(s, me) {
    if (s.status !== 'playing') return null;
    // Accept a draw offer only when clearly behind.
    if (s.drawOffer && s.drawOffer !== me && colorOf(s, me)) {
      const p = pos(s);
      const myView = p.turn === colorOf(s, me) ? evaluate(p) : -evaluate(p);
      if (myView < -200) return { type: 'acceptDraw' };
    }
    if (playerOf(s, s.turn) !== me) return null;
    const m = bestMove(pos(s), s.rng, 2);
    return m ? { type: 'move', from: m.from, to: m.to, ...(m.promo ? { promo: m.promo } : {}) } : null;
  },

  view(s, me): ChessView {
    const color = colorOf(s, me);
    const p = pos(s);
    return {
      board: s.board,
      turn: s.turn,
      white: s.white,
      black: s.black,
      myColor: color,
      moves: color === s.turn && s.status === 'playing' ? legalMoves(p) : [],
      check: s.status === 'playing' || s.status === 'checkmate' ? inCheck(s.board, s.turn) : false,
      status: s.status,
      winner: s.winner,
      drawReason: s.drawReason,
      drawOffer: s.drawOffer,
      history: s.history,
      last: s.last,
      games: s.games,
    };
  },
};

export interface ChessView {
  board: string[];
  turn: ChessColor;
  white: string;
  black: string;
  /** null for people watching. */
  myColor: ChessColor | null;
  /** Your legal moves when it's your turn (promotions listed once per piece). */
  moves: ChessMove[];
  /** The side to move is in check. */
  check: boolean;
  status: ChessStatus;
  winner: string | null;
  drawReason: string | null;
  drawOffer: string | null;
  history: string[];
  last: ChessMove | null;
  games: number;
}
