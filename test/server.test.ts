import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { PROTOCOL_VERSION, type MirrorView, type RoomView } from '../src/shared/engine';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

let clock = Date.now();
const app = await createApp({ ...loadConfig({}), corsOrigins: ['*'] }, undefined, () => clock);
let url = '';
const sockets: Socket[] = [];
const viewsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'views');
const saveView = (name: string, v: unknown) => {
  if (process.env.WRITE_VIEWS) writeFileSync(join(viewsDir, `${name}.json`), JSON.stringify(v, null, 1) + '\n');
};

beforeAll(async () => {
  if (process.env.WRITE_VIEWS) mkdirSync(viewsDir, { recursive: true });
  url = `http://localhost:${await app.listen(0)}`;
});
afterEach(() => sockets.splice(0).forEach((s) => s.disconnect()));
afterAll(() => app.close());

/** A connected client that remembers the latest room:state it was sent. */
async function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(s);
  await new Promise<void>((r) => s.on('connect', () => r()));
  const c = {
    s,
    view: null as RoomView | null,
    closed: null as string | null,
    emit: (event: string, payload: object = {}) => s.timeout(2000).emitWithAck(event, { v: PROTOCOL_VERSION, ...payload }) as Promise<any>,
    /** Wait until the latest view satisfies `pred`. */
    until: async (pred: (v: RoomView) => boolean) => {
      for (let i = 0; i < 100; i++) {
        if (c.view && pred(c.view)) return c.view;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`timed out; last view: ${JSON.stringify(c.view)?.slice(0, 400)}`);
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  s.on('room:closed', (p: { reason: string }) => (c.closed = p.reason));
  return c;
}

async function roomWith(names: string[], group = 'friends', tier = 'regular') {
  const host = await client();
  const created = await host.emit('room:create', { name: names[0], group, tier });
  expect(created.ok).toBe(true);
  const guests = [];
  for (const n of names.slice(1)) {
    const g = await client();
    expect((await g.emit('room:join', { code: created.code.toLowerCase(), name: n })).ok).toBe(true);
    guests.push(g);
  }
  await host.until((v) => v.players.length === names.length);
  return { host, guests, code: created.code as string, all: [host, ...guests] };
}

describe('rooms', () => {
  it('creates a 4-letter room and lets guests join by code (any case)', async () => {
    const { host, guests, code } = await roomWith(['Ada', 'Bayo', 'Chi']);
    expect(code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(host.view!.me.isHost).toBe(true);
    const g = await guests[1].until((v) => v.players.length === 3);
    expect(g.me.isHost).toBe(false);
    expect(g.players.map((p) => p.name)).toEqual(['Ada', 'Bayo', 'Chi']);
    saveView('lobby', g);
    const res = await fetch(`${url}/rooms/${code}`).then((r) => r.json());
    expect(res).toMatchObject({ exists: true, players: 3 });
  });

  it('rejects bad codes, bad names and names of connected seats', async () => {
    const { code } = await roomWith(['Ada']);
    const c = await client();
    expect(await c.emit('room:join', { code: 'ZZZZ', name: 'X' })).toEqual({ ok: false, error: 'not_found' });
    expect(await c.emit('room:join', { code, name: '' })).toEqual({ ok: false, error: 'bad_name' });
    expect(await c.emit('room:join', { code, name: 'x'.repeat(30) })).toEqual({ ok: false, error: 'bad_name' });
    expect(await c.emit('room:join', { code, name: 'shithead' })).toEqual({ ok: false, error: 'bad_name' });
    // Same name as a seat that's still connected: probably them, reconnecting.
    expect(await c.emit('room:join', { code, name: 'ada' })).toEqual({ ok: false, error: 'seat_busy' });
  });

  it('tells outdated apps to update', async () => {
    const { code } = await roomWith(['Ada']);
    const c = await client();
    expect(await c.s.timeout(2000).emitWithAck('room:join', { code, name: 'Old' })).toEqual({ ok: false, error: 'update_required' });
    expect(await c.emit('room:join', { code, name: 'Old', v: 0 })).toEqual({ ok: false, error: 'update_required' });
    expect((await c.emit('room:join', { code, name: 'New' })).ok).toBe(true);
  });

  it('caps the tier to what the group allows', async () => {
    const host = await client();
    await host.emit('room:create', { name: 'Boss', group: 'office', tier: 'afterDark' });
    expect((await host.until((v) => !!v.code)).tier).toBe('clean');
  });

  it('only the host can start, kick or end', async () => {
    const { guests, host } = await roomWith(['Ada', 'Bayo', 'Chi']);
    expect(await guests[0].emit('game:start', { gameId: 'imposter' })).toEqual({ ok: false, error: 'not_host' });
    expect(await guests[0].emit('room:kick', { playerId: host.view!.me.id })).toEqual({ ok: false, error: 'not_host' });
    expect(await guests[0].emit('game:end')).toEqual({ ok: false, error: 'not_host' });
  });

  it('needs enough players and an allowed game', async () => {
    const { host } = await roomWith(['Ada', 'Bayo']);
    expect(await host.emit('game:start', { gameId: 'imposter' })).toEqual({ ok: false, error: 'not_enough_players' });
    expect(await host.emit('game:start', { gameId: 'charades' })).toEqual({ ok: false, error: 'bad_game' });
    expect(await host.emit('game:start', { gameId: 'guess-the-colleague' })).toEqual({ ok: false, error: 'bad_game' });
  });
});

describe('imposter over sockets', () => {
  it('each player only sees their own secret, then plays a full round', async () => {
    const { host, all } = await roomWith(['Ada', 'Bayo', 'Chi', 'Dayo']);
    expect((await host.emit('game:start', { gameId: 'imposter' })).ok).toBe(true);
    const views = await Promise.all(all.map((c) => c.until((v) => v.mode === 'game')));
    const games = views.map((v) => v.game as any);
    const imps = games.filter((g) => g.me.role === 'imposter');
    expect(imps).toHaveLength(1);
    expect(imps[0].me.word).toBeNull();
    const crew = games.filter((g) => g.me.role === 'crew');
    expect(new Set(crew.map((g) => g.me.word)).size).toBe(1);
    for (const g of games) expect(g.imposterId).toBeNull();
    saveView('imposter-reveal-crew', views[games.indexOf(crew[0])]);
    saveView('imposter-reveal-imposter', views[games.indexOf(imps[0])]);

    for (const c of all) await c.emit('game:action', { action: { type: 'ready' } });
    let g = (await host.until((v) => (v.game as any).phase === 'clues')).game as any;
    saveView('imposter-clues', host.view);
    for (const id of g.turnOrder) {
      const c = all.find((x) => x.view!.me.id === id)!;
      await c.emit('game:action', { action: { type: 'clue' } });
    }
    g = (await host.until((v) => (v.game as any).phase === 'vote')).game as any;
    saveView('imposter-vote', host.view);

    const impId = all.find((c) => (c.view!.game as any).me.role === 'imposter')!.view!.me.id;
    for (const c of all) {
      const me = c.view!.me.id;
      const target = me === impId ? all.find((x) => x.view!.me.id !== me)!.view!.me.id : impId;
      await c.emit('game:action', { action: { type: 'vote', target } });
    }
    g = (await host.until((v) => (v.game as any).phase === 'guess')).game as any;
    expect(g.imposterId).toBe(impId);
    // The caught imposter still can't see the word, and can't judge their own guess.
    const impClient = all.find((c) => c.view!.me.id === impId)!;
    const crewClient = all.find((c) => c.view!.me.id !== impId)!;
    const impView = (await impClient.until((v) => (v.game as any).phase === 'guess')).game as any;
    expect(impView.word).toBeNull();
    expect(impView.canJudge).toBe(false);
    const crewView = (await crewClient.until((v) => (v.game as any).phase === 'guess')).game as any;
    expect(crewView.word).toBeTruthy();
    expect(crewView.canJudge).toBe(true);
    await impClient.emit('game:action', { action: { type: 'guessWord', text: 'pizza?' } });
    await impClient.emit('game:action', { action: { type: 'imposterGuess', right: true } });
    expect(((await crewClient.until((v) => (v.game as any).guessText === 'pizza?')).game as any).phase).toBe('guess');
    await crewClient.emit('game:action', { action: { type: 'imposterGuess', right: false } });
    const done = await host.until((v) => (v.game as any).phase === 'result');
    saveView('imposter-result', done);
    expect((done.game as any).scores[impId]).toBe(0);
  });
});

describe('most likely to + two truths', () => {
  it('runs a Most Likely To round with anonymous results', async () => {
    const { host, all } = await roomWith(['Ada', 'Bayo', 'Chi'], 'church', 'clean');
    await host.emit('game:start', { gameId: 'most-likely-to', options: { rounds: 3 } });
    await Promise.all(all.map((c) => c.until((v) => v.mode === 'game')));
    saveView('mlt-vote', host.view);
    const target = all[1].view!.me.id;
    for (const c of all) await c.emit('game:action', { action: { type: 'vote', target } });
    const v = await host.until((x) => (x.game as any).phase === 'reveal');
    saveView('mlt-reveal', v);
    expect((v.game as any).tally).toEqual([{ id: target, count: 3 }]);
    expect(JSON.stringify(v.game)).not.toMatch(/"votes"/);
  });

  it('runs Two Truths and hides the lie until reveal', async () => {
    const { host, all } = await roomWith(['Ada', 'Bayo', 'Chi']);
    await host.emit('game:start', { gameId: 'two-truths' });
    await Promise.all(all.map((c) => c.until((v) => v.mode === 'game')));
    saveView('two-truths-write', host.view);
    for (const c of all) await c.emit('game:action', { action: { type: 'submit', statements: ['I can swim', 'I have a twin', 'I met a king'], lie: 1 } });
    const v = await host.until((x) => (x.game as any).phase === 'guess');
    saveView('two-truths-guess', v);
    expect((v.game as any).lie).toBeNull();
    const star = (v.game as any).spotlight;
    for (const c of all) if (c.view!.me.id !== star) await c.emit('game:action', { action: { type: 'guess', index: 1 } });
    const r = await host.until((x) => (x.game as any).phase === 'reveal');
    saveView('two-truths-reveal', r);
    expect((r.game as any).lie).toBe(1);
  });
});

describe('reconnect, kick, mirror, host handover', () => {
  it('a dropped player resumes their seat with their token', async () => {
    const { host, code } = await roomWith(['Ada', 'Bayo']);
    const phone = await client();
    const joined = await phone.emit('room:join', { code, name: 'Chi' });
    expect(await phone.emit('room:resume', { code, token: 'nope' })).toEqual({ ok: false, error: 'bad_token' });
    phone.s.disconnect();
    await host.until((v) => v.players.find((p) => p.id === joined.playerId)?.connected === false);
    const again = await client();
    const resumed = await again.emit('room:resume', { code, token: joined.token });
    expect(resumed).toMatchObject({ ok: true, playerId: joined.playerId });
    await host.until((v) => v.players.find((p) => p.id === joined.playerId)?.connected === true);
    expect(host.view!.players).toHaveLength(3);
  });

  it('opening the same seat elsewhere closes the old connection', async () => {
    const { guests, code } = await roomWith(['Ada', 'Bayo']);
    const first = await client();
    const joined = await first.emit('room:join', { code, name: 'Chi' });
    const second = await client();
    await second.emit('room:resume', { code, token: joined.token });
    await new Promise((r) => setTimeout(r, 50));
    expect(first.closed).toBe('opened_elsewhere');
    expect((await second.until((v) => !!v)).me.name).toBe('Chi');
    expect(guests.length).toBe(1);
  });

  it('kicked players are told and cannot resume', async () => {
    const { host, code } = await roomWith(['Ada', 'Bayo']);
    const c = await client();
    const joined = await c.emit('room:join', { code, name: 'Troll' });
    expect((await host.emit('room:kick', { playerId: joined.playerId })).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(c.closed).toBe('kicked');
    expect(await c.emit('room:resume', { code, token: joined.token })).toEqual({ ok: false, error: 'kicked' });
    expect(host.view!.players.map((p) => p.name)).toEqual(['Ada', 'Bayo']);
  });

  it('relays the host mirror to watchers, and only the host can send it', async () => {
    const { host, guests } = await roomWith(['Ada', 'Bayo']);
    const view: MirrorView = {
      gameId: 'charades', title: 'Charades', headline: "Team 1's turn", card: null, cardHidden: true,
      remainingMs: 42_000, scores: [{ name: 'Team 1', score: 2, active: true }], log: [{ text: 'Lion', result: 'correct' }],
    };
    expect(await guests[0].emit('mirror:update', { view })).toEqual({ ok: false, error: 'not_host' });
    expect(await host.emit('mirror:update', { view: { nope: 1 } })).toEqual({ ok: false, error: 'bad_request' });
    expect((await host.emit('mirror:update', { view })).ok).toBe(true);
    const v = await guests[0].until((x) => x.mode === 'mirror');
    saveView('mirror', v);
    expect(v.mirror).toEqual(view);
    await host.emit('mirror:stop');
    expect((await guests[0].until((x) => x.mode === 'lobby')).mirror).toBeNull();
  });

  it('hands host to the next connected player when the host stays away', async () => {
    const { host, guests } = await roomWith(['Ada', 'Bayo', 'Chi']);
    host.s.disconnect();
    await guests[0].until((v) => v.players[0].connected === false);
    clock += 61_000;
    const { changed } = app.rooms.sweep();
    expect(changed.length).toBeGreaterThan(0);
    const room = app.rooms.get(guests[0].view!.code)!;
    expect(room.hostId).toBe(guests[0].view!.me.id);
  });

  it('host leaving passes host on immediately', async () => {
    const { host, guests } = await roomWith(['Ada', 'Bayo']);
    await host.emit('room:leave');
    const v = await guests[0].until((x) => x.players.length === 1);
    expect(v.me.isHost).toBe(true);
  });

  it('late joiners spectate the current Imposter round', async () => {
    const { host, code } = await roomWith(['Ada', 'Bayo', 'Chi']);
    await host.emit('game:start', { gameId: 'imposter' });
    const late = await client();
    await late.emit('room:join', { code, name: 'Dayo' });
    const v = await late.until((x) => x.mode === 'game');
    expect((v.game as any).me.role).toBeNull();
    expect((v.game as any).me.word).toBeNull();
  });
});
