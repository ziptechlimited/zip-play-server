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
    const app1 = await createApp(config, { rooms: await mongoStore(mongod.getUri()) });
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
    const app2 = await createApp(config, { rooms: await mongoStore(mongod.getUri()) });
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
    expect(() => loadConfig({ NODE_ENV: 'production', CORS_ORIGINS: 'https://zipplay.vercel.app' })).toThrow(/JWT_SECRET/);
    const secret = 'x'.repeat(40);
    expect(loadConfig({ NODE_ENV: 'production', CORS_ORIGINS: 'https://zipplay.vercel.app', JWT_SECRET: secret }).corsOrigins).toEqual(['https://zipplay.vercel.app']);
  });
});

describe('MongoDB stats and accounts', () => {
  it('stores plays (deduped, capped per device per day), ratings, reports and users', async () => {
    const { connectMongo } = await import('../src/store');
    const { mongoStats } = await import('../src/stats');
    const { mongoUsers, Auth } = await import('../src/auth');
    await connectMongo(mongod.getUri());
    const stats = mongoStats();
    const at = Date.UTC(2026, 10, 20, 12);
    const plays = Array.from({ length: 8 }, (_, i) => ({ id: `d1:p${i}`, deviceId: 'd1', gameId: 'charades', group: 'friends' as const, mode: 'solo' as const, players: 5, at }));
    await stats.addPlays(plays);
    await stats.addPlays(plays.slice(0, 2)); // re-sent: ignored
    await stats.addPlays([{ id: 'd2:p0', deviceId: 'd2', gameId: 'charades', group: 'friends', mode: 'local', players: 4, at }]);
    await stats.rate({ deviceId: 'd1', playId: 'p0', gameId: 'charades', group: 'friends', vote: 1, at });
    await stats.rate({ deviceId: 'd1', playId: 'p0', gameId: 'charades', group: 'friends', vote: -1, at }); // changed vote
    await stats.rate({ deviceId: 'd2', playId: 'p0', gameId: 'charades', group: 'friends', vote: 1, at });
    const s = await stats.summary(at - 1000);
    const solo = s.plays.find((p) => p.mode === 'solo')!;
    expect(solo).toMatchObject({ gameId: 'charades', group: 'friends', day: '2026-11-20', plays: 5 });
    expect(s.plays.find((p) => p.mode === 'local')!.plays).toBe(1);
    expect(s.ratings).toEqual([{ gameId: 'charades', group: 'friends', likes: 1, dislikes: 1 }]);
    expect(s.devices).toBe(2);
    await stats.addReport({ roomCode: 'BCDF', isPublic: true, group: 'friends', gameId: null, reporterName: 'A', targetName: 'T', reason: 'spam', autoKicked: false, at });
    expect((await stats.reports(10))[0]).toMatchObject({ targetName: 'T', at });

    const auth = new Auth(mongoUsers(), 'secret'.repeat(8), ['admin@x.co']);
    const reg = await auth.register({ email: 'admin@x.co', password: 'longenough', name: 'Admin' });
    expect(reg.ok).toBe(true);
    expect((await auth.register({ email: 'ADMIN@x.co', password: 'longenough', name: 'Admin' })).ok).toBe(false);
    const login = await auth.login({ email: 'admin@x.co', password: 'longenough' });
    expect(login.ok && (await auth.verify(login.token))?.role).toBe('admin');

    // Google accounts: several password-only users (googleId null) coexist
    // with the unique googleId index; linking and profile edits persist.
    const g = new Auth(mongoUsers(), 'secret'.repeat(8), [], Date.now, async (t) =>
      t === 'tok' ? { sub: 'g-9', email: 'admin@x.co', emailVerified: true, name: 'A', picture: null, iat: 0 } : t === 'tok2' ? { sub: 'g-10', email: 'new@x.co', emailVerified: true, name: 'New Person', picture: null, iat: 0 } : null,
    );
    expect((await g.register({ email: 'second@x.co', password: 'longenough', name: 'Second' })).ok).toBe(true);
    const linked = await g.googleSignIn('tok');
    expect(linked.ok && linked.user).toMatchObject({ email: 'admin@x.co', google: true, hasPassword: true });
    const fresh = await g.googleSignIn('tok2');
    expect(fresh.ok && fresh.created && fresh.user).toMatchObject({ name: 'New Person', hasPassword: false });
    const id = fresh.ok ? fresh.user.id : '';
    await g.updateProfile(id, { avatar: 'a:fox' });
    expect((await mongoUsers().byGoogleId('g-10'))?.avatar).toBe('a:fox');

    const { mongoFeedback } = await import('../src/feedback');
    const fb = mongoFeedback();
    await fb.add({ id: 'f1', kind: 'bug', message: 'Crash', rating: null, contact: 'a@b.co', platform: 'ios', appVersion: '1.0.0', device: null, userId: id, userEmail: 'new@x.co', at });
    expect(await fb.list(10, 'bug')).toEqual([expect.objectContaining({ id: 'f1', message: 'Crash', at })]);
    await fb.forgetUser(id);
    expect((await fb.list(10))[0]).toMatchObject({ userId: null, userEmail: null, contact: null });
  }, 60_000);
});
