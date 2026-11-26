// Rooms, seats and game state. No sockets in here: the socket layer calls
// these methods and broadcasts `viewFor` to every connected player afterwards.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  GROUP_POLICY, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_GAMES, effectiveTier, normalizeCode,
  type GroupType, type MirrorView, type RoomError, type RoomMode, type RoomView, type Session, type Tier,
} from './shared/engine';
import type { Config } from './config';
import { cardsFor, roomGameAllowed } from './content';
import { cleanName } from './names';

export interface Player {
  id: string;
  name: string;
  token: string;
  connected: boolean;
  socketId: string | null;
  joinedAt: number;
}

export interface Room {
  code: string;
  group: GroupType;
  tier: Tier;
  hostId: string;
  players: Player[];
  mode: RoomMode;
  gameId: string | null;
  game: { id: string; state: unknown } | null;
  mirror: MirrorView | null;
  kickedTokens: string[];
  createdAt: number;
  /** Last time anyone was connected. */
  activeAt: number;
  hostAwaySince: number | null;
  version: number;
}

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: RoomError };
const fail = (error: RoomError) => ({ ok: false as const, error });

const MAX_MIRROR_BYTES = 16_000;

export class RoomManager {
  readonly rooms = new Map<string, Room>();

  constructor(
    private config: Pick<Config, 'maxPlayers' | 'hostGraceMs' | 'idleRoomMs'>,
    private now: () => number = Date.now,
  ) {}

  // ── Seats ────────────────────────────────────────────────────────────────

  create(input: { name: unknown; group: unknown; tier: unknown; gameId?: unknown }): Result<{ room: Room; player: Player }> {
    const name = cleanName(input.name);
    if (!name) return fail('bad_name');
    if (typeof input.group !== 'string' || !(input.group in GROUP_POLICY)) return fail('bad_request');
    const group = input.group as GroupType;
    const requested = (['clean', 'regular', 'afterDark'] as Tier[]).includes(input.tier as Tier) ? (input.tier as Tier) : 'clean';
    const tier = effectiveTier({ group, tier: requested, isPublic: false });
    const player = this.newPlayer(name);
    const t = this.now();
    const room: Room = {
      code: this.newCode(), group, tier, hostId: player.id, players: [player], mode: 'lobby',
      gameId: typeof input.gameId === 'string' && roomGameAllowed(input.gameId, { group, tier, isPublic: false }) ? input.gameId : null,
      game: null, mirror: null, kickedTokens: [], createdAt: t, activeAt: t, hostAwaySince: null, version: 1,
    };
    this.rooms.set(room.code, room);
    return { ok: true, room, player };
  }

  join(codeInput: unknown, nameInput: unknown): Result<{ room: Room; player: Player }> {
    const room = this.get(codeInput);
    if (!room) return fail('not_found');
    const name = cleanName(nameInput);
    if (!name) return fail('bad_name');
    const same = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (same?.connected) return fail('name_taken');
    if (same) {
      // Someone rejoining from a new device: give them their old seat back.
      same.token = randomBytes(18).toString('base64url');
      return { ok: true, room, player: same };
    }
    if (room.players.length >= this.config.maxPlayers) return fail('room_full');
    const player = this.newPlayer(name);
    room.players.push(player);
    this.syncGame(room);
    this.touch(room);
    return { ok: true, room, player };
  }

  resume(codeInput: unknown, token: unknown): Result<{ room: Room; player: Player }> {
    const room = this.get(codeInput);
    if (!room) return fail('not_found');
    if (typeof token !== 'string') return fail('bad_token');
    if (room.kickedTokens.includes(token)) return fail('kicked');
    const player = room.players.find((p) => p.token === token);
    return player ? { ok: true, room, player } : fail('bad_token');
  }

  /** Bind a socket to a seat. Returns the socket that previously held it, if any. */
  attach(room: Room, player: Player, socketId: string): string | null {
    const previous = player.socketId && player.socketId !== socketId ? player.socketId : null;
    player.socketId = socketId;
    player.connected = true;
    if (player.id === room.hostId) room.hostAwaySince = null;
    room.activeAt = this.now();
    this.touch(room);
    return previous;
  }

  detach(room: Room, socketId: string): boolean {
    const player = room.players.find((p) => p.socketId === socketId);
    if (!player) return false;
    player.socketId = null;
    player.connected = false;
    if (player.id === room.hostId) room.hostAwaySince = this.now();
    room.activeAt = this.now();
    this.touch(room);
    return true;
  }

  leave(room: Room, playerId: string): void {
    this.remove(room, playerId);
  }

  kick(room: Room, by: string, target: unknown): Result<{ player: Player }> {
    if (by !== room.hostId) return fail('not_host');
    const player = room.players.find((p) => p.id === target);
    if (!player || player.id === by) return fail('bad_request');
    room.kickedTokens.push(player.token);
    this.remove(room, player.id);
    return { ok: true, player };
  }

  makeHost(room: Room, by: string, target: unknown): Result {
    if (by !== room.hostId) return fail('not_host');
    const player = room.players.find((p) => p.id === target);
    if (!player) return fail('bad_request');
    room.hostId = player.id;
    room.hostAwaySince = player.connected ? null : this.now();
    this.touch(room);
    return { ok: true };
  }

  // ── Games ────────────────────────────────────────────────────────────────

  select(room: Room, by: string, gameId: unknown): Result {
    if (by !== room.hostId) return fail('not_host');
    if (gameId !== null && (typeof gameId !== 'string' || !roomGameAllowed(gameId, this.session(room)))) return fail('bad_game');
    room.gameId = gameId as string | null;
    this.touch(room);
    return { ok: true };
  }

  start(room: Room, by: string, gameId: unknown, options: unknown): Result {
    if (by !== room.hostId) return fail('not_host');
    if (typeof gameId !== 'string' || !roomGameAllowed(gameId, this.session(room))) return fail('bad_game');
    const def = ROOM_GAMES[gameId];
    if (room.players.length < def.minPlayers) return fail('not_enough_players');
    const opts = options && typeof options === 'object' ? (options as Record<string, unknown>) : {};
    const state = def.init({
      players: room.players.map(({ id, name }) => ({ id, name })),
      cards: cardsFor(gameId, this.session(room)),
      seed: randomInt(0, 2 ** 32 - 1),
      options: opts,
    });
    room.mode = 'game';
    room.gameId = gameId;
    room.game = { id: gameId, state };
    room.mirror = null;
    this.touch(room);
    return { ok: true };
  }

  action(room: Room, by: string, action: unknown): Result<{ changed: boolean }> {
    if (room.mode !== 'game' || !room.game) return fail('bad_request');
    if (!action || typeof action !== 'object' || typeof (action as { type?: unknown }).type !== 'string') return fail('bad_request');
    const def = ROOM_GAMES[room.game.id];
    const next = def.reduce(room.game.state, action as { type: string }, by, by === room.hostId);
    if (next === room.game.state) return { ok: true, changed: false };
    room.game = { id: room.game.id, state: next };
    this.touch(room);
    return { ok: true, changed: true };
  }

  end(room: Room, by: string): Result {
    if (by !== room.hostId) return fail('not_host');
    room.mode = 'lobby';
    room.game = null;
    room.mirror = null;
    this.touch(room);
    return { ok: true };
  }

  mirrorUpdate(room: Room, by: string, view: unknown): Result {
    if (by !== room.hostId) return fail('not_host');
    if (!isMirrorView(view) || JSON.stringify(view).length > MAX_MIRROR_BYTES) return fail('bad_request');
    room.mode = 'mirror';
    room.gameId = view.gameId;
    room.game = null;
    room.mirror = view;
    this.touch(room);
    return { ok: true };
  }

  // ── Views & housekeeping ─────────────────────────────────────────────────

  viewFor(room: Room, playerId: string): RoomView {
    const me = room.players.find((p) => p.id === playerId)!;
    return {
      code: room.code,
      me: { id: me.id, name: me.name, isHost: me.id === room.hostId },
      group: room.group,
      tier: room.tier,
      players: room.players.map((p) => ({ id: p.id, name: p.name, connected: p.connected, isHost: p.id === room.hostId })),
      mode: room.mode,
      gameId: room.gameId,
      game: room.game ? ROOM_GAMES[room.game.id].view(room.game.state, playerId) : null,
      mirror: room.mirror,
      version: room.version,
    };
  }

  /** Pass host on if they've been gone too long; delete abandoned rooms. */
  sweep(): { changed: Room[]; removed: Room[] } {
    const t = this.now();
    const changed: Room[] = [];
    const removed: Room[] = [];
    for (const room of this.rooms.values()) {
      const anyone = room.players.some((p) => p.connected);
      if (!anyone && t - room.activeAt > this.config.idleRoomMs) {
        this.rooms.delete(room.code);
        removed.push(room);
        continue;
      }
      if (room.hostAwaySince !== null && t - room.hostAwaySince > this.config.hostGraceMs) {
        const next = room.players.find((p) => p.connected && p.id !== room.hostId);
        if (next) {
          room.hostId = next.id;
          room.hostAwaySince = null;
          // A mirror only makes sense while its host is there to drive it.
          if (room.mode === 'mirror') {
            room.mode = 'lobby';
            room.mirror = null;
          }
          this.touch(room);
          changed.push(room);
        }
      }
    }
    return { changed, removed };
  }

  get(codeInput: unknown): Room | undefined {
    return typeof codeInput === 'string' ? this.rooms.get(normalizeCode(codeInput)) : undefined;
  }

  restore(room: Room) {
    for (const p of room.players) {
      p.connected = false;
      p.socketId = null;
    }
    room.hostAwaySince ??= this.now();
    this.rooms.set(room.code, room);
  }

  private session(room: Room): Session {
    return { group: room.group, tier: room.tier, isPublic: false };
  }

  private remove(room: Room, playerId: string) {
    room.players = room.players.filter((p) => p.id !== playerId);
    if (room.hostId === playerId) {
      const next = room.players.find((p) => p.connected) ?? room.players[0];
      if (next) {
        room.hostId = next.id;
        room.hostAwaySince = next.connected ? null : this.now();
      }
      if (room.mode === 'mirror') {
        room.mode = 'lobby';
        room.mirror = null;
      }
    }
    if (room.players.length === 0) {
      this.rooms.delete(room.code);
      return;
    }
    this.syncGame(room);
    this.touch(room);
  }

  private syncGame(room: Room) {
    if (!room.game) return;
    const def = ROOM_GAMES[room.game.id];
    room.game = { id: room.game.id, state: def.syncPlayers(room.game.state, room.players.map(({ id, name }) => ({ id, name }))) };
  }

  private touch(room: Room) {
    room.version += 1;
  }

  private newPlayer(name: string): Player {
    return { id: randomUUID().slice(0, 8), name, token: randomBytes(18).toString('base64url'), connected: false, socketId: null, joinedAt: this.now() };
  }

  private newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
  }
}

function isMirrorView(v: unknown): v is MirrorView {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.gameId === 'string' && typeof m.title === 'string' && typeof m.headline === 'string' &&
    typeof m.cardHidden === 'boolean' && Array.isArray(m.scores) && Array.isArray(m.log) &&
    (m.remainingMs === null || typeof m.remainingMs === 'number') && (m.card === null || typeof m.card === 'object')
  );
}
