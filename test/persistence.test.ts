// Rooms survive a server restart/redeploy when MONGODB_URI is set: the old
// server flushes to Mongo on shutdown, the new one restores, and players'
// saved tokens resume their seats mid-game.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { io as connect, type Socket } from 'socket.io-client';
import { PROTOCOL_VERSION, type ImposterView, type RoomView } from '../src/shared/engine';
import { createApp } from '../src/app';
import { loadConfig, parseOrigins } from '../src/config';
import { mongoStore } from '../src/store';

let mongod: MongoMemoryServer;
const sockets: Socket[] = [];
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
}, 60_000);
afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  await mongod?.stop();
});

const config = { ...loadConfig({}), corsOrigins: ['*'] };

async function client(url: string) {
  const s = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  sockets.push(s);
  await new Promise<void>((r) => s.on('connect', () => r()));
  const c = {
    view: null as RoomView | null,
    emit: (event: string, payload: object = {}) => s.timeout(3000).emitWithAck(event, { v: PROTOCOL_VERSION, ...payload }) as Promise<any>,
    until: async (pred: (v: RoomView) => boolean) => {
      for (let i = 0; i < 150; i++) {
        if (c.view && pred(c.view)) return c.view;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('timed out');
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  return c;
}

describe('MongoDB persistence', () => {
  it('a game in progress survives a restart and players resume their seats', async () => {
    // ── First server: start a game ───────────────────────────────────────
    const app1 = await createApp(config, await mongoStore(mongod.getUri()));
    const url1 = `http://localhost:${await app1.listen(0)}`;
    const names = ['Ada', 'Bayo', 'Chi'];
    const seats: { token: string; playerId: string }[] = [];
    const clients = [];
    let code = '';
    for (const [i, name] of names.entries()) {
      const c = await client(url1);
      const res = i === 0 ? await c.emit('room:create', { name, group: 'office', tier: 'clean' }) : await c.emit('room:join', { code, name });
      expect(res.ok).toBe(true);
      code = res.code;
      seats.push({ token: res.token, playerId: res.playerId });
      clients.push(c);
    }
    expect((await clients[0].emit('game:start', { gameId: 'imposter' })).ok).toBe(true);
    const before = await Promise.all(clients.map((c) => c.until((v) => v.mode === 'game')));
    const roles = before.map((v) => (v.game as ImposterView).me.role);
    const word = (before.find((v) => (v.game as ImposterView).me.role === 'crew')!.game as ImposterView).me.word;
    await clients[0].emit('game:action', { action: { type: 'ready' } });
    await clients[0].until((v) => (v.game as ImposterView).ready.length === 1);

    // ── Redeploy: old server shuts down (flushes), new one restores ──────
    await app1.close();
    sockets.splice(0).forEach((s) => s.disconnect());
    const app2 = await createApp(config, await mongoStore(mongod.getUri()));
    expect(app2.rooms.rooms.size).toBe(1);
    const url2 = `http://localhost:${await app2.listen(0)}`;

    const after = [];
    for (const seat of seats) {
      const c = await client(url2);
      const res = await c.emit('room:resume', { code, token: seat.token });
      expect(res).toMatchObject({ ok: true, playerId: seat.playerId });
      after.push(await c.until((v) => v.mode === 'game'));
    }
    const restored = after.map((v) => v.game as ImposterView);
    expect(restored.map((g) => g.me.role)).toEqual(roles);
    expect(restored.find((g) => g.me.role === 'crew')!.me.word).toBe(word);
    expect(restored[0].ready).toHaveLength(1); // the last action before shutdown was kept
    expect(after[0].me.isHost).toBe(true);
    expect(after[0].tier).toBe('clean');

    // The game carries on normally after the restart.
    const res = await (await client(url2)).emit('room:resume', { code, token: 'nope' });
    expect(res).toEqual({ ok: false, error: 'bad_token' });
    await app2.close();
  }, 60_000);

  it('allowed origins support exact URLs and preview wildcards', () => {
    const [exact, preview] = parseOrigins('https://zipplay.vercel.app/, https://zipplay-*.vercel.app');
    expect(exact).toBe('https://zipplay.vercel.app');
    const re = preview as RegExp;
    expect(re.test('https://zipplay-git-main-ziptech.vercel.app')).toBe(true);
    expect(re.test('https://zipplay-abc123.vercel.app')).toBe(true);
    expect(re.test('https://evil.com/?https://zipplay-x.vercel.app')).toBe(false);
    expect(re.test('https://zipplay-x.vercel.app.evil.com')).toBe(false);
    expect(re.test('https://zipplay-a.b.vercel.app')).toBe(false);
  });

  it('production refuses to boot without CORS_ORIGINS', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/CORS_ORIGINS/);
    expect(loadConfig({ NODE_ENV: 'production', CORS_ORIGINS: 'https://zipplay.vercel.app' }).corsOrigins).toEqual(['https://zipplay.vercel.app']);
  });
});
