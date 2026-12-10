import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { PROTOCOL_VERSION, callApp, parseCallLink, type ChatMessage, type ChatPush, type ReactionPush, type RoomView } from '../src/shared/engine';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

const app = await createApp({ ...loadConfig({}), corsOrigins: ['*'] });
let url = '';
const sockets: Socket[] = [];
beforeAll(async () => {
  url = `http://localhost:${await app.listen(0)}`;
});
afterEach(() => sockets.splice(0).forEach((s) => s.disconnect()));
afterAll(() => app.close());

const wait = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
};

async function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(s);
  await new Promise<void>((r) => s.on('connect', () => r()));
  const c = {
    s,
    view: null as RoomView | null,
    chat: [] as ChatMessage[],
    reactions: [] as ReactionPush[],
    emit: (event: string, payload: object = {}) => s.timeout(3000).emitWithAck(event, { v: PROTOCOL_VERSION, ...payload }) as Promise<any>,
    until: async (pred: (v: RoomView) => boolean) => {
      await wait(() => !!c.view && pred(c.view), 'view');
      return c.view!;
    },
  };
  s.on('room:state', (v: RoomView) => (c.view = v));
  s.on('room:chat', (p: ChatPush) => (c.chat = p.replace ? p.messages : [...c.chat, ...p.messages]));
  s.on('room:react', (p: ReactionPush) => c.reactions.push(p));
  return c;
}

async function room(names: string[], group = 'friends', tier = 'regular') {
  const host = await client();
  const created = await host.emit('room:create', { name: names[0], group, tier });
  expect(created.ok).toBe(true);
  const guests = [];
  for (const n of names.slice(1)) {
    const g = await client();
    expect((await g.emit('room:join', { code: created.code, name: n })).ok).toBe(true);
    guests.push(g);
  }
  await host.until((v) => v.players.length === names.length);
  return { host, guests, code: created.code as string, all: [host, ...guests] };
}

describe('call links', () => {
  it('accepts WhatsApp, Google Meet and Zoom links and tidies them', () => {
    expect(parseCallLink('https://call.whatsapp.com/voice/AbC123')).toBe('https://call.whatsapp.com/voice/AbC123');
    expect(parseCallLink('  call.whatsapp.com/video/xyz ')).toBe('https://call.whatsapp.com/video/xyz');
    expect(parseCallLink('http://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij');
    expect(parseCallLink('https://us05web.zoom.us/j/123?pwd=abc')).toBe('https://us05web.zoom.us/j/123?pwd=abc');
    expect(callApp('https://call.whatsapp.com/voice/x')).toBe('WhatsApp');
    expect(callApp('https://meet.google.com/x')).toBe('Google Meet');
  });

  it('refuses other sites and tricks', () => {
    for (const bad of [
      'https://evil.com/call.whatsapp.com',
      'https://call.whatsapp.com.evil.com/voice/x',
      'https://user:pw@meet.google.com/abc',
      'https://meet.google.com/',
      'javascript:alert(1)',
      'https://notzoom.us/j/1',
      '',
      42,
    ]) {
      expect(parseCallLink(bad)).toBeNull();
    }
  });
});

describe('room chat', () => {
  it('sends messages to everyone, and catches up whoever joins later', async () => {
    const { host, guests, code } = await room(['Ada', 'Bayo']);
    expect(await guests[0].emit('chat:send', { text: '  hello\n\n  everyone  ' })).toEqual({ ok: true });
    await wait(() => host.chat.length === 1 && guests[0].chat.length === 1, 'chat');
    expect(host.chat[0]).toMatchObject({ name: 'Bayo', text: 'hello everyone', from: guests[0].view!.me.id });

    const late = await client();
    expect((await late.emit('room:join', { code, name: 'Chi' })).ok).toBe(true);
    await wait(() => late.chat.length === 1, 'history');
    expect(late.chat[0].text).toBe('hello everyone');
  });

  it('rejects empty messages and cuts long ones', async () => {
    const { host } = await room(['Ada', 'Bayo']);
    expect(await host.emit('chat:send', { text: '   ' })).toEqual({ ok: false, error: 'bad_request' });
    expect(await host.emit('chat:send', { text: 5 })).toEqual({ ok: false, error: 'bad_request' });
    await host.emit('chat:send', { text: 'x'.repeat(500) });
    await wait(() => host.chat.length === 1, 'chat');
    expect(host.chat[0].text).toHaveLength(200);
  });

  it('masks bad words in clean rooms only', async () => {
    const clean = await room(['Ada', 'Bayo'], 'office', 'clean');
    await clean.guests[0].emit('chat:send', { text: 'what a shithead move' });
    await wait(() => clean.host.chat.length === 1, 'chat');
    expect(clean.host.chat[0].text).not.toContain('shithead');

    const loose = await room(['Ada', 'Bayo'], 'friends', 'regular');
    await loose.guests[0].emit('chat:send', { text: 'what a shithead move' });
    await wait(() => loose.host.chat.length === 1, 'chat');
    expect(loose.host.chat[0].text).toContain('shithead');
  });

  it('slows down floods', async () => {
    const { host } = await room(['Ada']);
    const results = [];
    for (let i = 0; i < 10; i++) results.push(await host.emit('chat:send', { text: `spam ${i}` }));
    expect(results.filter((r) => r.ok).length).toBeLessThanOrEqual(7);
    expect(results.some((r) => r.error === 'rate_limited')).toBe(true);
  });

  it('the host can turn chat off', async () => {
    const { host, guests } = await room(['Ada', 'Bayo']);
    expect(host.view!.chatOn).toBe(true);
    expect(await guests[0].emit('room:setChat', { on: false })).toEqual({ ok: false, error: 'not_host' });
    expect((await host.emit('room:setChat', { on: false })).ok).toBe(true);
    await guests[0].until((v) => !v.chatOn);
    expect(await guests[0].emit('chat:send', { text: 'hi' })).toEqual({ ok: false, error: 'bad_request' });
  });

  it('reactions reach everyone; unknown emoji are refused', async () => {
    const { host, guests } = await room(['Ada', 'Bayo']);
    expect((await guests[0].emit('room:react', { emoji: '😂' })).ok).toBe(true);
    await wait(() => host.reactions.length === 1, 'reaction');
    expect(host.reactions[0]).toEqual({ from: guests[0].view!.me.id, emoji: '😂' });
    expect(await guests[0].emit('room:react', { emoji: '🍆' })).toEqual({ ok: false, error: 'bad_request' });
  });
});

describe('call link in a room', () => {
  it('only the host shares it, and everyone sees it', async () => {
    const { host, guests } = await room(['Ada', 'Bayo']);
    expect(host.view!.callLink).toBeNull();
    expect(await guests[0].emit('room:setCall', { link: 'https://meet.google.com/abc-defg-hij' })).toEqual({ ok: false, error: 'not_host' });
    expect(await host.emit('room:setCall', { link: 'https://evil.com/x' })).toEqual({ ok: false, error: 'bad_request' });
    expect((await host.emit('room:setCall', { link: 'call.whatsapp.com/voice/AbC' })).ok).toBe(true);
    expect((await guests[0].until((v) => !!v.callLink)).callLink).toBe('https://call.whatsapp.com/voice/AbC');
    expect((await host.emit('room:setCall', { link: null })).ok).toBe(true);
    await guests[0].until((v) => v.callLink === null);
  });
});

describe('muting players who are out', () => {
  it("the host can mute dead Mafia players until the game ends; reactions still work", async () => {
    const { host, guests, code } = await room(['Ada', 'Bayo', 'Chi', 'Dayo', 'Ebuka']);
    expect(await host.emit('room:muteOut', { on: true })).toEqual({ ok: false, error: 'bad_request' }); // no game yet
    expect((await host.emit('game:start', { gameId: 'mafia' })).ok).toBe(true);
    const dead = guests[0];
    const deadId = (await dead.until((v) => v.mode === 'game')).me.id;
    expect(dead.view!.muteOut).toBe(false);

    // Kill Bayo directly: the night's outcome depends on random roles.
    const live = app.rooms.get(code)!;
    const state = live.game!.state as { alive: string[] };
    live.game!.state = { ...state, alive: state.alive.filter((p) => p !== deadId) };

    expect((await dead.emit('chat:send', { text: 'not muted yet' })).ok).toBe(true);
    expect(await guests[1].emit('room:muteOut', { on: true })).toEqual({ ok: false, error: 'not_host' });
    expect((await host.emit('room:muteOut', { on: true })).ok).toBe(true);
    expect((await dead.until((v) => v.muteOut === true)).me.muted).toBe(true);
    expect((await guests[1].until((v) => v.muteOut === true)).me.muted).toBe(false);

    expect(await dead.emit('chat:send', { text: 'Chi is mafia' })).toEqual({ ok: false, error: 'muted' });
    expect((await dead.emit('room:react', { emoji: '😮' })).ok).toBe(true);
    expect((await guests[1].emit('chat:send', { text: 'still talking' })).ok).toBe(true);
    await wait(() => host.chat.some((m) => m.text === 'still talking'), 'living chat');
    expect(host.chat.map((m) => m.text)).not.toContain('Chi is mafia');

    // Game over: the dead can talk again.
    expect((await host.emit('game:end')).ok).toBe(true);
    expect((await dead.until((v) => v.mode === 'lobby')).muteOut).toBeNull();
    expect(dead.view!.me.muted).toBe(false);
    expect((await dead.emit('chat:send', { text: 'it was Chi' })).ok).toBe(true);
  });

  it('games with no one out have no mute switch', async () => {
    const { host } = await room(['Ada', 'Bayo', 'Chi']);
    await host.emit('game:start', { gameId: 'most-likely-to' });
    expect((await host.until((v) => v.mode === 'game')).muteOut).toBeNull();
    expect(await host.emit('room:muteOut', { on: true })).toEqual({ ok: false, error: 'bad_request' });
  });
});
