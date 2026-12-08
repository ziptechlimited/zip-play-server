// Computer players and pass-and-play seats, over real sockets.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { PROTOCOL_VERSION, type RoomView, type SheddingView, type ChessView } from '../src/shared/engine';

const app = await createApp({ ...loadConfig({}), corsOrigins: ['*'], botDelayMs: 5 });
let url = '';
const sockets: Socket[] = [];
beforeAll(async () => {
  url = `http://localhost:${await app.listen(0)}`;
});
afterEach(() => sockets.splice(0).forEach((s) => s.disconnect()));
afterAll(() => app.close());

async function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(s);
  await new Promise<void>((r) => s.on('connect', () => r()));
  const c = {
    view: null as RoomView | null,
    emit: (event: string, payload: object = {}) => s.timeout(2000).emitWithAck(event, { v: PROTOCOL_VERSION, ...payload }) as Promise<any>,
    until: async (pred: (v: RoomView) => boolean, tries = 1000) => {
      for (let i = 0; i < tries; i++) {
        if (c.view && pred(c.view)) return c.view;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`timed out; last view: ${JSON.stringify(c.view)?.slice(0, 600)}`);
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  return c;
}

describe('computer players', () => {
  it('fill seats in a card game and play their own turns', async () => {
    const host = await client();
    const made = await host.emit('room:create', { name: 'Ada', group: 'friends', tier: 'regular', gameId: 'shapes' });
    expect(made.ok).toBe(true);
    expect((await host.emit('room:addSeat', { kind: 'bot' })).ok).toBe(true);
    expect((await host.emit('room:addSeat', { kind: 'bot' })).ok).toBe(true);
    const lobby = await host.until((v) => v.players.length === 3);
    expect(lobby.players.filter((p) => p.bot).map((p) => p.name)).toEqual(['Kemi', 'Tobi']);
    expect((await host.emit('game:start', { gameId: 'shapes' })).ok).toBe(true);
    // Play our own turns (first playable card, else market) until the game ends.
    for (let i = 0; i < 400; i++) {
      const v = await host.until((x) => {
        const g = x.game as SheddingView | null;
        return !!g && (g.phase === 'over' || g.turn === x.me.id);
      }, 3000);
      const g = v.game as SheddingView;
      if (g.phase === 'over') break;
      const card = g.playable[0];
      const res = card
        ? await host.emit('game:action', { action: { type: 'play', card, call: card.startsWith('whot') ? 'circle' : undefined } })
        : await host.emit('game:action', { action: { type: 'draw' } });
      expect(res.ok).toBe(true);
      await host.until((x) => (x.game as SheddingView).moves !== g.moves);
    }
    const end = (await host.until((x) => (x.game as SheddingView).phase === 'over')).game as SheddingView;
    expect(end.winner).not.toBeNull();
  }, 30_000);

  it('only go in table games, never become host, and the host can remove them', async () => {
    const host = await client();
    await host.emit('room:create', { name: 'Ada', group: 'friends', tier: 'regular', gameId: 'imposter' });
    expect((await host.emit('room:addSeat', { kind: 'bot' })).error).toBe('bad_game');
    await host.emit('room:select', { gameId: 'chess' });
    const bot = await host.emit('room:addSeat', { kind: 'bot' });
    expect((await host.emit('room:addSeat', { kind: 'bot' })).error).toBe('room_full'); // chess seats two
    expect((await host.emit('room:makeHost', { playerId: bot.playerId })).ok).toBe(false);
    await host.emit('room:select', { gameId: 'imposter' });
    expect((await host.emit('game:start', { gameId: 'imposter' })).error).toBe('bad_game');
    expect((await host.emit('room:kick', { playerId: bot.playerId })).ok).toBe(true);
    expect((await host.until((v) => v.players.length === 1)).players[0].name).toBe('Ada');
  });
});

describe('pass and play', () => {
  it('one device plays both sides of a chess game, seeing whichever seat is to move', async () => {
    const host = await client();
    await host.emit('room:create', { name: 'Ada', group: 'friends', tier: 'regular', gameId: 'chess' });
    const seat = await host.emit('room:addSeat', { kind: 'local', name: 'Bayo', avatar: 'a:fox' });
    expect(seat.ok).toBe(true);
    const lobby = await host.until((v) => v.players.length === 2);
    expect(lobby.players[1]).toMatchObject({ name: 'Bayo', avatar: 'a:fox', owner: lobby.me.id });
    expect(lobby.seats).toMatchObject({ owned: [lobby.me.id, seat.playerId] });
    await host.emit('game:start', { gameId: 'chess' });
    let v = await host.until((x) => !!x.game);
    let g = v.game as ChessView;
    const white = g.white;
    expect(v.me.id).toBe(white); // the seat to move is shown
    expect(v.me.isHost).toBe(true); // host controls stay with the device
    expect(g.moves.length).toBe(20);
    // e2-e4 as white, then e7-e5 as black: both from this one device.
    expect((await host.emit('game:action', { action: { type: 'move', from: 12, to: 28 }, as: v.me.id })).ok).toBe(true);
    v = await host.until((x) => (x.game as ChessView).history.length === 1);
    g = v.game as ChessView;
    expect(v.me.id).not.toBe(white);
    expect(g.myColor).toBe('b');
    expect((await host.emit('game:action', { action: { type: 'move', from: 52, to: 36 }, as: v.me.id })).ok).toBe(true);
    await host.until((x) => (x.game as ChessView).history.length === 2);
  });

  it("can't act for a seat it doesn't own", async () => {
    const host = await client();
    const guest = await client();
    const { code } = await host.emit('room:create', { name: 'Ada', group: 'friends', tier: 'regular', gameId: 'chess' });
    await guest.emit('room:join', { code, name: 'Chi' });
    await host.emit('game:start', { gameId: 'chess' });
    const hv = await host.until((x) => !!x.game);
    const g = hv.game as ChessView;
    const guestId = (await guest.until((x) => !!x.game)).me.id;
    // The host tries to move for the guest's colour.
    const res = await host.emit('game:action', { action: { type: 'move', from: g.white === guestId ? 12 : 52, to: g.white === guestId ? 28 : 36 }, as: guestId });
    expect(res.ok).toBe(false);
  });
});
