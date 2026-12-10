import type { Server, Socket } from 'socket.io';
import { MIN_PROTOCOL, SERVER_EVENTS, type RoomError } from './shared/engine';
import type { Auth } from './auth';
import type { Player, Result, Room, RoomManager } from './rooms';
import type { StatsStore } from './stats';
import type { RoomStore } from './store';

type AckFn = (res: unknown) => void;
interface SocketData {
  code?: string;
  playerId?: string;
  bucket: { tokens: number; at: number };
  chatBucket: { tokens: number; at: number };
}

const RATE = { perSecond: 15, burst: 40 };
/** Chat and reactions: a short burst, then about one a second. */
const CHAT_RATE = { perSecond: 1, burst: 6 };

/** Pause before a computer player moves, so people can follow along. */
export const BOT_DELAY_MS = 900;

export function wireSockets(io: Server, rooms: RoomManager, store: RoomStore, deps: { auth: Auth; stats: StatsStore }, botDelay = BOT_DELAY_MS) {
  const botTimers = new Map<string, NodeJS.Timeout>();
  const broadcast = (room: Room) => {
    store.save(room);
    for (const p of room.players) if (p.socketId) io.to(p.socketId).emit(SERVER_EVENTS.state, rooms.viewFor(room, p.id));
    scheduleBots(room);
  };
  /** Computer players take their turn after a short pause, one move at a time. */
  const scheduleBots = (room: Room) => {
    if (!rooms.hasBots(room) || room.mode !== 'game' || botTimers.has(room.code)) return;
    botTimers.set(room.code, setTimeout(() => {
      botTimers.delete(room.code);
      const live = rooms.get(room.code);
      if (live && rooms.botMove(live)) broadcast(live);
    }, botDelay));
  };

  const closeSocket = (socketId: string, reason: RoomError | 'opened_elsewhere' | 'left') => {
    const s = io.sockets.sockets.get(socketId);
    if (!s) return;
    s.emit(SERVER_EVENTS.closed, { reason });
    (s.data as SocketData).code = undefined;
    (s.data as SocketData).playerId = undefined;
  };

  io.on('connection', (socket: Socket) => {
    const data = socket.data as SocketData;
    data.bucket = { tokens: RATE.burst, at: Date.now() };
    data.chatBucket = { tokens: CHAT_RATE.burst, at: Date.now() };

    const take = (bucket: { tokens: number; at: number }, rate: { perSecond: number; burst: number }) => {
      const t = Date.now();
      bucket.tokens = Math.min(rate.burst, bucket.tokens + ((t - bucket.at) / 1000) * rate.perSecond);
      bucket.at = t;
      if (bucket.tokens < 1) return false;
      bucket.tokens -= 1;
      return true;
    };
    const allowed = () => take(data.bucket, RATE);

    const current = (): { room: Room; player: Player } | null => {
      const room = data.code ? rooms.get(data.code) : undefined;
      const player = room?.players.find((p) => p.id === data.playerId && p.socketId === socket.id);
      return room && player ? { room, player } : null;
    };

    const seat = (room: Room, player: Player) => {
      const prev = current();
      if (prev && (prev.room !== room || prev.player !== player)) {
        rooms.detach(prev.room, socket.id);
        broadcast(prev.room);
      }
      const replaced = rooms.attach(room, player, socket.id);
      if (replaced) closeSocket(replaced, 'opened_elsewhere');
      data.code = room.code;
      data.playerId = player.id;
      broadcast(room);
      // Catch up on the conversation (also after a reconnect).
      socket.emit(SERVER_EVENTS.chat, { messages: room.chat, replace: true });
      return { code: room.code, playerId: player.id, token: player.token };
    };

    /** Register a handler with rate limiting, ack and error safety. */
    const on = (event: string, handler: (payload: any) => Result<object> | object | Promise<Result<object> | object>) => {
      socket.on(event, async (payload: unknown, ack?: AckFn) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!allowed()) return reply({ ok: false, error: 'rate_limited' });
        try {
          const res = await handler(payload ?? {});
          reply('ok' in res ? res : { ok: true, ...res });
        } catch (e) {
          console.error(`error in ${event}`, e);
          reply({ ok: false, error: 'bad_request' });
        }
      });
    };

    /** Handler that needs the caller to be seated in a room. */
    const inRoom = (event: string, handler: (ctx: { room: Room; player: Player }, payload: any) => Result<object>) =>
      on(event, (payload) => {
        const ctx = current();
        if (!ctx) return { ok: false, error: 'not_found' };
        const res = handler(ctx, payload);
        if (res.ok && rooms.get(ctx.room.code)) broadcast(ctx.room);
        return res;
      });

    const tooOld = (p: { v?: unknown }) => typeof p.v !== 'number' || p.v < MIN_PROTOCOL;

    on('room:create', async (p) => {
      if (tooOld(p)) return { ok: false, error: 'update_required' };
      // Public rooms need a signed-in host; private rooms never do (signing in just keeps your seat across devices).
      const user = p.auth ? await deps.auth.verify(p.auth) : null;
      if (p.public === true && !user) return { ok: false, error: 'auth_required' };
      const isPublic = p.public === true && !!user;
      const res = rooms.create({
        name: p.name, avatar: p.avatar, group: p.group, tier: p.tier, gameId: p.gameId, isPublic, hostUserId: isPublic ? user!.id : null, userId: user?.id ?? null,
      });
      return res.ok ? { ok: true, ...seat(res.room, res.player) } : res;
    });

    on('room:join', async (p) => {
      if (tooOld(p)) return { ok: false, error: 'update_required' };
      const user = p.auth ? await deps.auth.verify(p.auth) : null;
      const res = rooms.join(p.code, p.name, p.avatar, { prevToken: p.prevToken, userId: user?.id ?? null });
      return res.ok ? { ok: true, ...seat(res.room, res.player) } : res;
    });

    on('room:resume', (p) => {
      if (tooOld(p)) return { ok: false, error: 'update_required' };
      const res = rooms.resume(p.code, p.token);
      return res.ok ? { ok: true, ...seat(res.room, res.player) } : res;
    });

    on('room:leave', () => {
      const ctx = current();
      if (!ctx) return { ok: true };
      rooms.leave(ctx.room, ctx.player.id);
      data.code = data.playerId = undefined;
      if (rooms.get(ctx.room.code)) broadcast(ctx.room);
      else store.remove(ctx.room.code);
      return { ok: true };
    });

    inRoom('room:kick', ({ room, player }, p) => {
      const res = rooms.kick(room, player.id, p.playerId);
      if (res.ok && res.player.socketId) closeSocket(res.player.socketId, 'kicked');
      return res.ok ? { ok: true } : res;
    });
    inRoom('room:makeHost', ({ room, player }, p) => rooms.makeHost(room, player.id, p.playerId));
    inRoom('room:addSeat', ({ room, player }, p) => {
      const res = rooms.addSeat(room, player.id, p);
      return res.ok ? { ok: true, playerId: res.player.id } : res;
    });
    inRoom('room:select', ({ room, player }, p) => rooms.select(room, player.id, p.gameId ?? null));
    inRoom('game:start', ({ room, player }, p) => rooms.start(room, player.id, p.gameId, p.options));
    inRoom('game:end', ({ room, player }) => rooms.end(room, player.id));
    inRoom('mirror:update', ({ room, player }, p) => rooms.mirrorUpdate(room, player.id, p.view));
    inRoom('mirror:stop', ({ room, player }) => rooms.end(room, player.id));
    inRoom('room:report', ({ room, player }, p) => {
      const res = rooms.report(room, player.id, p.playerId, p.reason);
      if (!res.ok) return res;
      if (res.autoKick && res.target.socketId) closeSocket(res.target.socketId, 'kicked');
      deps.stats
        .addReport({
          roomCode: room.code, isPublic: room.isPublic, group: room.group, gameId: room.gameId, reporterName: player.name,
          targetName: res.target.name, reason: String(p.reason), autoKicked: res.autoKick, at: Date.now(),
          ...(room.chat.some((m) => m.from === res.target.id) ? { chat: rooms.recentChat(room, res.target.id) } : {}),
        })
        .catch((e) => console.error('report save failed', e));
      return { ok: true };
    });

    inRoom('room:setCall', ({ room, player }, p) => rooms.setCall(room, player.id, p.link));
    inRoom('room:setChat', ({ room, player }, p) => rooms.setChat(room, player.id, p.on));
    inRoom('room:setLateJoin', ({ room, player }, p) => rooms.setLateJoin(room, player.id, p.mode));
    inRoom('room:admit', ({ room, player }, p) => rooms.admit(room, player.id, p.playerId));
    inRoom('room:standIn', ({ room, player }, p) => rooms.standIn(room, player.id, p.playerId, p.on));
    inRoom('room:muteOut', ({ room, player }, p) => rooms.setMuteOut(room, player.id, p.on));

    /** Send to everyone in the room without changing the room view. */
    const toRoom = (room: Room, event: string, payload: unknown) => {
      for (const p of room.players) if (p.socketId) io.to(p.socketId).emit(event, payload);
    };

    on('chat:send', (p) => {
      const ctx = current();
      if (!ctx) return { ok: false, error: 'not_found' };
      if (!take(data.chatBucket, CHAT_RATE)) return { ok: false, error: 'rate_limited' };
      const res = rooms.chat(ctx.room, ctx.player.id, p.text);
      if (!res.ok) return res;
      store.save(ctx.room);
      toRoom(ctx.room, SERVER_EVENTS.chat, { messages: [res.message] });
      return { ok: true };
    });

    on('room:react', (p) => {
      const ctx = current();
      if (!ctx) return { ok: false, error: 'not_found' };
      if (!take(data.chatBucket, CHAT_RATE)) return { ok: false, error: 'rate_limited' };
      const res = rooms.react(ctx.room, p.emoji);
      if (!res.ok) return res;
      toRoom(ctx.room, SERVER_EVENTS.react, { from: ctx.player.id, emoji: res.emoji });
      return { ok: true };
    });

    // Actions don't go through inRoom: unchanged state shouldn't trigger a broadcast.
    on('game:action', (p) => {
      const ctx = current();
      if (!ctx) return { ok: false, error: 'not_found' };
      const res = rooms.action(ctx.room, ctx.player.id, p.action, p.as);
      if (res.ok && res.changed) broadcast(ctx.room);
      return res.ok ? { ok: true } : res;
    });

    socket.on('disconnect', () => {
      const ctx = current();
      if (ctx && rooms.detach(ctx.room, socket.id)) broadcast(ctx.room);
    });
  });

  return {
    broadcast,
    /** Cancel pending computer moves (shutdown). */
    stopBots: () => {
      for (const t of botTimers.values()) clearTimeout(t);
      botTimers.clear();
    },
  };
}
