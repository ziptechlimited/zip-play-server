// Coming back to your own seat, late joiners, and players who drop offline mid-game.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { AWAY_MS, PROTOCOL_VERSION, type RoomView } from '../src/shared/engine';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

let clock = Date.now();
const app = await createApp({ ...loadConfig({}), corsOrigins: ['*'], botDelayMs: 5 }, {}, () => clock);
let url = '';
const sockets: Socket[] = [];
beforeAll(async () => {
  url = `http://localhost:${await app.listen(0)}`;
});
afterEach(() => sockets.splice(0).forEach((s) => s.disconnect()));
afterAll(() => app.close());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
      for (let i = 0; i < 200; i++) {
        if (c.view && pred(c.view)) return c.view;
        await sleep(10);
      }
      throw new Error(`timed out; last: ${JSON.stringify(c.view)?.slice(0, 300)}`);
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  s.on('room:closed', (p: { reason: string }) => (c.closed = p.reason));
  return c;
}

async function room(names: string[], opts: { group?: string; tier?: string } = {}) {
  const host = await client();
  const created = await host.emit('room:create', { name: names[0], group: opts.group ?? 'friends', tier: opts.tier ?? 'regular' });
  expect(created.ok).toBe(true);
  const guests = [];
  const tokens: string[] = [created.token];
  for (const n of names.slice(1)) {
    const g = await client();
    const res = await g.emit('room:join', { code: created.code, name: n });
    expect(res.ok).toBe(true);
    tokens.push(res.token);
    guests.push(g);
  }
  await host.until((v) => v.players.length === names.length);
  return { host, guests, code: created.code as string, tokens, all: [host, ...guests] };
}

const live = (code: string) => app.rooms.get(code)!;

const http = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(url + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await res.json()) as any;
};

describe('coming back to your seat', () => {
  it("this device's old token brings back its seat, even with a different name", async () => {
    const { host, guests, code, tokens } = await room(['Ada', 'Bayo']);
    const bayoId = guests[0].view!.me.id;
    guests[0].s.disconnect();
    await host.until((v) => !v.players.find((p) => p.id === bayoId)!.connected);
    const again = await client();
    const res = await again.emit('room:join', { code, name: 'Bayo 2', prevToken: tokens[1] });
    expect(res).toMatchObject({ ok: true, playerId: bayoId });
    expect((await host.until((v) => v.players.find((p) => p.id === bayoId)!.connected)).players).toHaveLength(2);
    // The old token no longer works; the new one does.
    expect((await (await client()).emit('room:resume', { code, token: tokens[1] })).error).toBe('bad_token');
  });

  it('same name while the old connection is still alive: seat_busy, then the seat once it drops', async () => {
    const { host, guests, code } = await room(['Ada', 'Bayo']);
    const bayoId = guests[0].view!.me.id;
    const phone2 = await client();
    expect(await phone2.emit('room:join', { code, name: 'bayo' })).toEqual({ ok: false, error: 'seat_busy' });
    guests[0].s.disconnect();
    await host.until((v) => !v.players.find((p) => p.id === bayoId)!.connected);
    expect(await phone2.emit('room:join', { code, name: 'bayo' })).toMatchObject({ ok: true, playerId: bayoId });
  });

  it("strangers can't take a signed-in player's seat by name; the account gets it back on any device", async () => {
    const reg = await http('POST', '/auth/register', { email: 'chi@example.com', password: 'chi password', name: 'Chi' });
    const { host, code } = await room(['Ada']);
    const laptop = await client();
    const joined = await laptop.emit('room:join', { code, name: 'Chi', auth: reg.token });
    expect(joined.ok).toBe(true);
    laptop.s.disconnect();
    await host.until((v) => v.players.some((p) => p.name === 'Chi' && !p.connected));
    expect(await (await client()).emit('room:join', { code, name: 'Chi' })).toEqual({ ok: false, error: 'name_taken' });
    // Same account, another device, another name: same seat.
    const phone = await client();
    expect(await phone.emit('room:join', { code, name: 'Chioma', auth: reg.token })).toMatchObject({ ok: true, playerId: joined.playerId });
  });

  it('a kicked account stays out, whatever name it uses', async () => {
    const reg = await http('POST', '/auth/register', { email: 'dayo@example.com', password: 'dayo password', name: 'Dayo' });
    const { host, code } = await room(['Ada']);
    const dayo = await client();
    const joined = await dayo.emit('room:join', { code, name: 'Dayo', auth: reg.token });
    await host.until((v) => v.players.length === 2);
    expect((await host.emit('room:kick', { playerId: joined.playerId })).ok).toBe(true);
    expect(await (await client()).emit('room:join', { code, name: 'Someone Else', auth: reg.token })).toEqual({ ok: false, error: 'kicked' });
    expect(await (await client()).emit('room:join', { code, name: 'Another', prevToken: joined.token })).toEqual({ ok: false, error: 'kicked' });
  });
});

describe('late joiners', () => {
  it('watch the current round, then play from the next one', async () => {
    const { host, code } = await room(['Ada', 'Bayo', 'Chi']);
    expect((await host.emit('game:start', { gameId: 'most-likely-to' })).ok).toBe(true);
    const late = await client();
    await late.emit('room:join', { code, name: 'Dayo' });
    const v = await late.until((x) => x.mode === 'game');
    expect(v.me.inRound).toBe(false);
    await host.emit('game:action', { action: { type: 'vote', target: v.players[1].id } });
    await host.emit('game:action', { action: { type: 'closeVote' } });
    await host.emit('game:action', { action: { type: 'next' } });
    expect((await late.until((x) => (x.game as { round: number }).round === 2)).me.inRound).toBe(true);
    expect(live(code).players.every((p) => !p.watching)).toBe(true);
  });

  it('in "host lets them in" mode they wait for the host', async () => {
    const { host, guests, code } = await room(['Ada', 'Bayo', 'Chi']);
    expect((await host.emit('room:setLateJoin', { mode: 'host' })).ok).toBe(true);
    await host.emit('game:start', { gameId: 'most-likely-to' });
    const late = await client();
    const joined = await late.emit('room:join', { code, name: 'Dayo' });
    expect((await host.until((x) => x.players.length === 4)).players[3].watching).toBe(true);
    const next = async (round: number) => {
      await host.emit('game:action', { action: { type: 'vote', target: host.view!.players[1].id } });
      await host.emit('game:action', { action: { type: 'closeVote' } });
      await host.emit('game:action', { action: { type: 'next' } });
      return late.until((x) => (x.game as { round: number }).round === round);
    };
    expect((await next(2)).me.inRound).toBe(false);
    expect(await guests[0].emit('room:admit', { playerId: joined.playerId })).toEqual({ ok: false, error: 'not_host' });
    expect((await host.emit('room:admit', { playerId: joined.playerId })).ok).toBe(true);
    expect((await next(3)).me.inRound).toBe(true);
  });

  it("a late joiner never sees Mafia's secret roles", async () => {
    const { host, code } = await room(['Ada', 'Bayo', 'Chi', 'Dayo', 'Ebuka']);
    expect((await host.emit('game:start', { gameId: 'mafia' })).ok).toBe(true);
    const late = await client();
    await late.emit('room:join', { code, name: 'Spy' });
    const v = await late.until((x) => x.mode === 'game' && !!x.game);
    expect(v.me.inRound).toBe(false);
    const g = v.game as { roles: Record<string, string>; checks: unknown[] };
    expect(g.roles).toEqual({});
    expect(g.checks).toEqual([]);
  });
});

describe('players who drop offline', () => {
  it('a vote stops waiting for someone who has been away for a while', async () => {
    const { host, guests, code } = await room(['Ada', 'Bayo', 'Chi']);
    await host.emit('game:start', { gameId: 'most-likely-to' });
    await host.until((v) => v.mode === 'game');
    const target = host.view!.players[0].id;
    await host.emit('game:action', { action: { type: 'vote', target } });
    await guests[0].emit('game:action', { action: { type: 'vote', target } });
    guests[1].s.disconnect();
    await host.until((v) => !v.players[2].connected);
    clock += AWAY_MS - 1000;
    app.rooms.sweep();
    expect((live(code).game!.state as { phase: string }).phase).toBe('vote');
    clock += 2000;
    app.rooms.sweep();
    expect((live(code).game!.state as { phase: string }).phase).toBe('reveal');
    expect(app.rooms.viewFor(live(code), host.view!.me.id).players[2].away).toBe(true);
  });

  it("the host can let the computer play an offline player's Ludo turns until they're back", async () => {
    const { host, guests, code, tokens } = await room(['Ada', 'Bayo']);
    await host.emit('room:select', { gameId: 'ludo' });
    expect((await host.emit('game:start', { gameId: 'ludo' })).ok).toBe(true);
    const bayoId = guests[0].view!.me.id;
    expect(await host.emit('room:standIn', { playerId: bayoId, on: true })).toEqual({ ok: false, error: 'bad_request' }); // still online
    guests[0].s.disconnect();
    await host.until((v) => !v.players.find((p) => p.id === bayoId)!.connected);
    expect((await host.emit('room:standIn', { playerId: bayoId, on: true })).ok).toBe(true);

    // Play Ada's turns by hand until the computer has taken one of Bayo's.
    type Ludo = { players: string[]; turn: number; phase: string; movable: number[] };
    const state = () => live(code).game!.state as Ludo;
    let bayoMoved = false;
    for (let i = 0; i < 60 && !bayoMoved; i++) {
      const s = state();
      if (s.players[s.turn] === bayoId) {
        const before = JSON.stringify(s);
        for (let j = 0; j < 50 && JSON.stringify(state()) === before; j++) await sleep(10);
        bayoMoved = JSON.stringify(state()) !== before;
      } else if (s.phase === 'roll') {
        await host.emit('game:action', { action: { type: 'roll' } });
      } else if (s.phase === 'move') {
        await host.emit('game:action', { action: { type: 'move', token: s.movable[0] } });
      }
    }
    expect(bayoMoved).toBe(true);

    // Bayo comes back: the computer stops.
    const back = await client();
    expect((await back.emit('room:resume', { code, token: tokens[1] })).ok).toBe(true);
    const v = await host.until((x) => x.players.find((p) => p.id === bayoId)!.connected);
    expect(v.players.find((p) => p.id === bayoId)!.standIn).toBeFalsy();
  });
});
