import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { PROTOCOL_VERSION, type RoomView, type TriviaView, type TwoTruthsView } from '../src/shared/engine';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { bundle } from '../src/content';
import { memoryStats, recommend, type StatsSummary } from '../src/stats';
import { CURRENT_PHASE } from '../src/shared/engine';

let clock = Date.UTC(2026, 10, 20, 12);
const app = await createApp({ ...loadConfig({ ADMIN_EMAILS: 'boss@ziptech.test' }), corsOrigins: ['*'] }, {}, () => clock);
let url = '';
const sockets: Socket[] = [];
beforeAll(async () => {
  url = `http://localhost:${await app.listen(0)}`;
});
afterEach(() => sockets.splice(0).forEach((s) => s.disconnect()));
afterAll(() => app.close());

const http = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

async function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(s);
  await new Promise<void>((r) => s.on('connect', () => r()));
  const c = {
    s,
    view: null as RoomView | null,
    closed: null as string | null,
    emit: (event: string, payload: object = {}) => s.timeout(3000).emitWithAck(event, { v: PROTOCOL_VERSION, ...payload }) as Promise<any>,
    until: async (pred: (v: RoomView) => boolean) => {
      for (let i = 0; i < 150; i++) {
        if (c.view && pred(c.view)) return c.view;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`timed out; last: ${JSON.stringify(c.view)?.slice(0, 300)}`);
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  s.on('room:closed', (p: { reason: string }) => (c.closed = p.reason));
  return c;
}

async function room(names: string[], opts: { group?: string; tier?: string; public?: boolean; auth?: string } = {}) {
  const host = await client();
  const created = await host.emit('room:create', { name: names[0], group: opts.group ?? 'friends', tier: opts.tier ?? 'regular', public: opts.public, auth: opts.auth });
  if (!created.ok) return { created, host, guests: [], all: [host] };
  const guests = [];
  for (const n of names.slice(1)) {
    const g = await client();
    expect((await g.emit('room:join', { code: created.code, name: n })).ok).toBe(true);
    guests.push(g);
  }
  await host.until((v) => v.players.length === names.length);
  return { created, host, guests, all: [host, ...guests] };
}

let hostToken = '';
let adminToken = '';

describe('accounts', () => {
  it('register, log in, me', async () => {
    const reg = await http('POST', '/auth/register', { email: ' Ada@Example.com ', password: 'correct horse', name: 'Ada' });
    expect(reg.status).toBe(201);
    expect(reg.body.user).toMatchObject({ email: 'ada@example.com', name: 'Ada', role: 'host' });
    expect(JSON.stringify(reg.body)).not.toMatch(/passwordHash|correct horse/);
    expect((await http('POST', '/auth/register', { email: 'ada@example.com', password: 'x'.repeat(8), name: 'Ada' })).status).toBe(409);
    expect((await http('POST', '/auth/register', { email: 'nope', password: 'x'.repeat(8), name: 'A' })).body.error).toBe('bad_email');
    expect((await http('POST', '/auth/register', { email: 'b@b.co', password: 'short', name: 'B' })).body.error).toBe('bad_password');
    expect((await http('POST', '/auth/login', { email: 'ada@example.com', password: 'wrong pass' })).status).toBe(401);
    expect((await http('POST', '/auth/login', { email: 'ghost@example.com', password: 'whatever1' })).body.error).toBe('bad_credentials');
    const login = await http('POST', '/auth/login', { email: 'ADA@example.com', password: 'correct horse' });
    expect(login.status).toBe(200);
    hostToken = login.body.token;
    expect((await http('GET', '/auth/me', undefined, hostToken)).body.user.name).toBe('Ada');
    expect((await http('GET', '/auth/me', undefined, 'garbage')).status).toBe(401);
  });

  it('admins come from ADMIN_EMAILS', async () => {
    adminToken = (await http('POST', '/auth/register', { email: 'boss@ziptech.test', password: 'admin password', name: 'Boss' })).body.token;
    expect((await http('GET', '/auth/me', undefined, adminToken)).body.user.role).toBe('admin');
    expect((await http('GET', '/admin/stats', undefined, hostToken)).status).toBe(403);
    expect((await http('GET', '/admin/stats', undefined)).status).toBe(401);
  });
});

describe('public rooms', () => {
  it('mask swear words in nicknames, in public and Clean rooms only', async () => {
    const pub = await room(['Sh1t Host', 'Fuuuck Guest'], { public: true, auth: hostToken });
    const names = (await pub.host.until((v) => v.players.length === 2)).players.map((p) => p.name);
    expect(names.some((n) => /sh1t|fuu+ck/i.test(n))).toBe(false);
    expect(names[1]).toMatch(/Guest$/);
    const clean = await room(['Ada', 'Sh1t Happens'], { tier: 'clean' });
    expect((await clean.host.until((v) => v.players.length === 2)).players[1].name).toBe('**** Happens');
    const regular = await room(['Ada', 'Sh1t Happens'], { tier: 'regular' });
    expect((await regular.host.until((v) => v.players.length === 2)).players[1].name).toBe('Sh1t Happens');
  });

  it('need a signed-in host, are always Clean, and are listed', async () => {
    const anon = await room(['Ada'], { public: true });
    expect(anon.created).toEqual({ ok: false, error: 'auth_required' });
    const r = await room(['Ada', 'Bayo'], { public: true, auth: hostToken, group: 'friends', tier: 'afterDark' });
    expect(r.created.ok).toBe(true);
    const v = await r.host.until((x) => x.isPublic);
    expect(v.tier).toBe('clean');
    const list = await http('GET', '/rooms/public?group=friends');
    expect(list.body.rooms.find((x: any) => x.code === r.created.code)).toMatchObject({ hostName: 'Ada', players: 2, maxPlayers: 20, group: 'friends' });
    expect((await http('GET', '/rooms/public?group=church')).body.rooms.find((x: any) => x.code === r.created.code)).toBeUndefined();
    // Private rooms are never listed; a room whose host is gone isn't either.
    const priv = await room(['Chi']);
    expect((await http('GET', '/rooms/public')).body.rooms.map((x: any) => x.code)).not.toContain(priv.created.code);
    r.host.s.disconnect();
    await r.guests[0].until((x) => !x.players[0].connected);
    expect((await http('GET', '/rooms/public')).body.rooms.map((x: any) => x.code)).not.toContain(r.created.code);
  });

  it('enough reports remove a player from a public room (never the host)', async () => {
    const r = await room(['Ada', 'Bayo', 'Chi', 'Troll'], { public: true, auth: hostToken });
    const [bayo, chi, troll] = r.guests;
    const trollId = troll.view!.me.id;
    expect((await bayo.emit('room:report', { playerId: trollId, reason: 'offensive' })).ok).toBe(true);
    expect((await bayo.emit('room:report', { playerId: trollId, reason: 'offensive' })).ok).toBe(true); // same reporter twice counts once
    expect(troll.closed).toBeNull();
    await chi.emit('room:report', { playerId: trollId, reason: 'spam' });
    await new Promise((res) => setTimeout(res, 50));
    expect(troll.closed).toBe('kicked');
    expect((await r.host.until((v) => v.players.length === 3)).players.map((p) => p.name)).not.toContain('Troll');
    expect((await troll.emit('room:resume', { code: r.created.code, token: 'x' })).ok).toBe(false);
    await bayo.emit('room:report', { playerId: r.host.view!.me.id, reason: 'other' });
    await chi.emit('room:report', { playerId: r.host.view!.me.id, reason: 'other' });
    expect(r.host.closed).toBeNull();
    expect(await bayo.emit('room:report', { playerId: trollId, reason: 'nonsense' })).toEqual({ ok: false, error: 'bad_request' });
    const reports = (await http('GET', '/admin/reports', undefined, adminToken)).body.reports;
    expect(reports.some((x: any) => x.targetName === 'Troll' && x.autoKicked)).toBe(true);
  });

  it('private rooms never auto-remove; the host decides', async () => {
    const r = await room(['Ada', 'Bayo', 'Chi', 'Dayo']);
    const target = r.guests[2];
    for (const g of r.guests.slice(0, 2)) await g.emit('room:report', { playerId: target.view!.me.id, reason: 'spam' });
    await new Promise((res) => setTimeout(res, 50));
    expect(target.closed).toBeNull();
  });
});

describe('moderation', () => {
  const submit = { type: 'submit', statements: ['I hate this shit', 'I am fine', 'Scunthorpe is a town'], lie: 1 };

  it('masks profanity in Clean rooms', async () => {
    const r = await room(['Ada', 'Bayo', 'Chi'], { group: 'office' });
    await r.host.emit('game:start', { gameId: 'two-truths' });
    await r.host.until((v) => v.mode === 'game');
    await r.host.emit('game:action', { action: submit });
    const mine = ((await r.host.until((v) => !!(v.game as TwoTruthsView).mine)).game as TwoTruthsView).mine!;
    expect(mine.statements).toEqual(['I hate this ****', 'I am fine', 'Scunthorpe is a town']);
  });

  it('leaves Regular rooms alone', async () => {
    const r = await room(['Ada', 'Bayo', 'Chi'], { group: 'friends', tier: 'regular' });
    await r.host.emit('game:start', { gameId: 'two-truths' });
    await r.host.until((v) => v.mode === 'game');
    await r.host.emit('game:action', { action: submit });
    const mine = ((await r.host.until((v) => !!(v.game as TwoTruthsView).mine)).game as TwoTruthsView).mine!;
    expect(mine.statements[0]).toBe('I hate this shit');
  });
});

describe('plays, likes, recommendations', () => {
  it('online games record a play and expose a playId for rating', async () => {
    const before = (await app.stats.summary(0)).plays.reduce((s, p) => s + p.plays, 0);
    const r = await room(['Ada', 'Bayo', 'Chi'], { group: 'church', tier: 'clean' });
    await r.host.emit('game:start', { gameId: 'most-likely-to' });
    const v = await r.guests[0].until((x) => x.mode === 'game');
    expect(v.playId).toMatch(/[0-9a-f-]{36}/);
    expect(Math.abs(v.serverNow - clock)).toBeLessThan(1000);
    const after = await app.stats.summary(0);
    expect(after.plays.reduce((s, p) => s + p.plays, 0)).toBe(before + 1);
    expect(after.plays.find((p) => p.gameId === 'most-likely-to' && p.mode === 'online' && p.group === 'church')).toBeTruthy();
    await r.host.emit('game:end');
    expect((await r.guests[0].until((x) => x.mode === 'lobby')).playId).toBeNull();
  });

  it('accepts offline plays and ratings; rejects junk, online, and duplicates', async () => {
    const dev = 'device-12345678';
    const ev = (o: object) => ({ id: Math.random().toString(36).slice(2), at: clock - 1000, group: 'church', gameId: 'charades', ...o });
    const res = await http('POST', '/stats/events', {
      deviceId: dev,
      events: [
        ev({ id: 'p1', type: 'play', mode: 'solo', players: 6 }),
        ev({ id: 'p1', type: 'play', mode: 'solo', players: 6 }), // duplicate (re-sent after a flaky upload)
        ev({ type: 'play', mode: 'online' }), // only the server records online plays
        ev({ type: 'play', mode: 'solo', gameId: 'not-a-game' }),
        ev({ type: 'play', mode: 'solo', at: clock - 40 * 86_400_000 }), // too old
        ev({ type: 'play', mode: 'solo', group: 'pirates' }),
        ev({ type: 'rate', playId: 'p1', vote: 1 }),
        ev({ type: 'rate', playId: 'p1', vote: -1 }), // changing your vote replaces it
        ev({ type: 'rate', playId: 'p2', vote: 5 }),
      ],
    });
    expect(res.body).toEqual({ ok: true, accepted: 4 });
    const s = await app.stats.summary(0);
    expect(s.plays.filter((p) => p.gameId === 'charades').reduce((a, p) => a + p.plays, 0)).toBe(1);
    expect(s.ratings.find((r) => r.gameId === 'charades' && r.group === 'church')).toMatchObject({ likes: 0, dislikes: 1 });
    expect((await http('POST', '/stats/events', { deviceId: 'x', events: [] })).status).toBe(400);
  });

  it('recommendations follow what a group plays and likes', async () => {
    const cold = (await http('GET', '/stats/recommendations?group=office')).body.games.map((g: any) => g.gameId);
    expect(cold).not.toContain('toolkit');
    expect(cold).not.toContain('finish-the-verse');
    expect(cold).toContain('guess-the-colleague');
    // Office groups play (and like) a lot of Trivia.
    const events = Array.from({ length: 12 }, (_, i) => [
      { id: `t${i}`, type: 'play', mode: 'local', gameId: 'trivia', group: 'office', players: 8, at: clock - i * 3_600_000 },
      { id: `r${i}`, type: 'rate', playId: `t${i}`, vote: 1, gameId: 'trivia', group: 'office', at: clock - i * 3_600_000 },
    ]).flat();
    // Spread over several devices so the per-device daily cap doesn't hide them.
    for (let d = 0; d < 3; d++) {
      await http('POST', '/stats/events', { deviceId: `office-phone-${d}`, events: events.map((e) => ({ ...e, id: `${d}-${e.id}`, ...(e.type === 'rate' ? { playId: `${d}-${e.playId}` } : {}) })) });
    }
    const recs = (await http('GET', '/stats/recommendations?group=office')).body.games;
    expect(recs[0].gameId).toBe('trivia');
    expect(recs[0].reason).toBe('Most played by Office groups');
    expect(recs[0].likePercent).toBe(100);
    // Other groups feel it a little, but not more than their own favourites.
    const church = (await http('GET', '/stats/recommendations?group=church')).body.games.map((g: any) => g.gameId);
    expect(church).toContain('trivia');
    expect(church.indexOf('trivia')).toBeLessThan(cold.length);
  });

  it('admin stats break plays and likes down by game, group and mode', async () => {
    const res = await http('GET', '/admin/stats?days=30', undefined, adminToken);
    expect(res.status).toBe(200);
    const trivia = res.body.games.find((g: any) => g.gameId === 'trivia');
    expect(trivia.groups.office.plays).toBeGreaterThanOrEqual(15);
    expect(trivia.modes.local).toBeGreaterThanOrEqual(15);
    expect(res.body.daily).toHaveLength(30);
    expect(res.body.totals.devices).toBeGreaterThan(0);
  });
});

describe('recommend() details', () => {
  const day = (offset: number) => new Date(clock - offset * 86_400_000).toISOString().slice(0, 10);
  it('with no data, keeps the catalog order', () => {
    const empty: StatsSummary = { plays: [], ratings: [], devices: 0 };
    const recs = recommend(empty, bundle.games, 'friends', clock);
    const expected = bundle.games
      .filter((g) => g.id !== 'toolkit' && g.phase <= CURRENT_PHASE && (g.groups.includes('*') || g.groups.includes('friends')))
      .map((g) => g.id);
    expect(recs.map((r) => r.gameId)).toEqual(expected);
    expect(recs.every((r) => r.reason === null)).toBe(true);
  });

  it('a well-disliked game drops below an equally played liked one', () => {
    const s: StatsSummary = {
      plays: [
        { gameId: 'charades', group: 'friends', mode: 'solo', day: day(1), plays: 20 },
        { gameId: 'imposter', group: 'friends', mode: 'online', day: day(1), plays: 20 },
      ],
      ratings: [
        { gameId: 'charades', group: 'friends', likes: 2, dislikes: 18 },
        { gameId: 'imposter', group: 'friends', likes: 18, dislikes: 2 },
      ],
      devices: 10,
    };
    const ids = recommend(s, bundle.games, 'friends', clock).map((r) => r.gameId);
    expect(ids.indexOf('imposter')).toBeLessThan(ids.indexOf('charades'));
  });

  it('old plays fade', () => {
    const s: StatsSummary = {
      plays: [
        { gameId: 'hot-takes', group: 'campus', mode: 'solo', day: day(80), plays: 30 },
        { gameId: 'draw-it', group: 'campus', mode: 'solo', day: day(2), plays: 10 },
      ],
      ratings: [],
      devices: 5,
    };
    const ids = recommend(s, bundle.games, 'campus', clock).map((r) => r.gameId);
    expect(ids.indexOf('draw-it')).toBeLessThan(ids.indexOf('hot-takes'));
  });

  it('caps one device at 5 plays of a game per day', async () => {
    const st = memoryStats();
    await st.addPlays(Array.from({ length: 50 }, (_, i) => ({ id: `x${i}`, deviceId: 'd1', gameId: 'charades', group: 'friends' as const, mode: 'solo' as const, players: 4, at: clock })));
    expect((await st.summary(0)).plays[0].plays).toBe(5);
  });
});

describe('trivia uses the server clock', () => {
  it('scores speed from server time, not the phone', async () => {
    const r = await room(['Ada', 'Bayo'], { group: 'friends', tier: 'clean' });
    await r.host.emit('game:start', { gameId: 'trivia', options: { seconds: 10 } });
    const v = (await r.host.until((x) => x.mode === 'game')).game as TriviaView;
    expect(v.deadline).toBe(clock + 10_000);
    clock += 5_000; // half the time used
    const choice = 0;
    await r.host.emit('game:action', { action: { type: 'answer', choice, at: 0 } }); // a forged early `at` is ignored
    clock += 7_000; // past the deadline and the 1s grace for network lag
    expect((await r.guests[0].emit('game:action', { action: { type: 'answer', choice: 1 } })).ok).toBe(true);
    await r.guests[0].emit('game:action', { action: { type: 'timeUp' } });
    const done = (await r.host.until((x) => (x.game as TriviaView).phase === 'reveal')).game as TriviaView;
    expect(done.answered).toEqual([r.host.view!.me.id]); // the late answer was refused
    if (done.correct === choice) expect(done.gained![r.host.view!.me.id]).toBe(750);
  });
});
