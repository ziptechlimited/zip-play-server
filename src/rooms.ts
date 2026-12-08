// Rooms, seats and game state. No sockets in here: the socket layer calls
// these methods and broadcasts `viewFor` to every connected player afterwards.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  GROUP_POLICY, REPORT_REASONS, TABLE_GAMES, avatarPreset, defaultAvatar, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_GAMES, effectiveTier, maskStrings, maskText, normalizeCode,
  type GroupType, type MirrorView, type PublicRoomInfo, type RoomError, type RoomMode, type RoomView, type Session, type Tier,
} from './shared/engine';
import type { Config } from './config';
import { cardsFor, roomGameAllowed } from './content';
import { cleanName } from './names';

export interface Player {
  id: string;
  name: string;
  /** Preset 'a:<id>' or an allowed photo URL (never a photo in public rooms). */
  avatar: string;
  token: string;
  connected: boolean;
  socketId: string | null;
  joinedAt: number;
  /** A computer player (table games). Played by the room itself. */
  bot?: boolean;
  /** A seat played on another player's device (pass and play): that player's id. */
  owner?: string | null;
}

/** Real people with their own connection (not computer or pass-and-play seats). */
export const isPerson = (p: Player) => !p.bot && !p.owner;

const BOT_NAMES = ['Kemi', 'Tobi', 'Zara', 'Femi', 'Ngozi', 'Bola', 'Dami', 'Ife'];
const BOT_AVATARS = ['a:robot', 'a:alien', 'a:ghost', 'a:dragon', 'a:shark', 'a:octopus', 'a:owl', 'a:cool'];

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
  isPublic: boolean;
  /** Signed-in account that opened a public room. */
  hostUserId: string | null;
  /** Current game play, recorded in stats and used for ratings. */
  playId: string | null;
  /** target player id → ids of players who reported them. */
  reports: Record<string, string[]>;
  /** Pass and play: the seat each device last showed (device owner → seat id). */
  focus?: Record<string, string>;
}

/** A game started online; recorded by the stats store. */
export interface PlayStarted {
  playId: string;
  room: Room;
  gameId: string;
  players: number;
  at: number;
}

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: RoomError };
const fail = (error: RoomError) => ({ ok: false as const, error });

const MAX_MIRROR_BYTES = 16_000;

export class RoomManager {
  readonly rooms = new Map<string, Room>();

  /** Called whenever an online game starts (for play stats). */
  onPlay: (p: PlayStarted) => void = () => {};

  constructor(
    private config: Pick<Config, 'maxPlayers' | 'hostGraceMs' | 'idleRoomMs' | 'maxPublicPlayers'>,
    private now: () => number = Date.now,
    /** Is this photo URL one we host (or Google's)? Others fall back to a preset. */
    private photoAllowed: (url: unknown) => boolean = () => false,
  ) {}

  /** Presets pass; photos only in private rooms and only from allowed hosts. */
  private avatarFor(input: unknown, player: Player, isPublic: boolean): string {
    if (avatarPreset(input)) return input as string;
    if (!isPublic && this.photoAllowed(input)) return input as string;
    return defaultAvatar(player.id);
  }

  private maxPlayers(room: Room) {
    return room.isPublic ? Math.min(this.config.maxPlayers, this.config.maxPublicPlayers) : this.config.maxPlayers;
  }

  // ── Seats ────────────────────────────────────────────────────────────────

  create(input: { name: unknown; avatar?: unknown; group: unknown; tier: unknown; gameId?: unknown; isPublic?: boolean; hostUserId?: string | null }): Result<{ room: Room; player: Player }> {
    const name = cleanName(input.name);
    if (!name) return fail('bad_name');
    if (typeof input.group !== 'string' || !(input.group in GROUP_POLICY)) return fail('bad_request');
    const group = input.group as GroupType;
    const requested = (['clean', 'regular', 'afterDark'] as Tier[]).includes(input.tier as Tier) ? (input.tier as Tier) : 'clean';
    const isPublic = input.isPublic === true;
    const tier = effectiveTier({ group, tier: requested, isPublic });
    const player = this.newPlayer(isPublic || tier === 'clean' ? maskText(name) : name);
    player.avatar = this.avatarFor(input.avatar, player, isPublic);
    const t = this.now();
    const room: Room = {
      code: this.newCode(), group, tier, hostId: player.id, players: [player], mode: 'lobby',
      gameId: typeof input.gameId === 'string' && roomGameAllowed(input.gameId, { group, tier, isPublic }) ? input.gameId : null,
      game: null, mirror: null, kickedTokens: [], createdAt: t, activeAt: t, hostAwaySince: null, version: 1,
      isPublic, hostUserId: input.hostUserId ?? null, playId: null, reports: {},
    };
    this.rooms.set(room.code, room);
    return { ok: true, room, player };
  }

  join(codeInput: unknown, nameInput: unknown, avatarInput?: unknown): Result<{ room: Room; player: Player }> {
    const room = this.get(codeInput);
    if (!room) return fail('not_found');
    const cleaned = cleanName(nameInput);
    if (!cleaned) return fail('bad_name');
    // Nicknames are shown to everyone, so they're masked like game text.
    const name = room.isPublic || room.tier === 'clean' ? maskText(cleaned) : cleaned;
    const same = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (same?.connected) return fail('name_taken');
    if (same) {
      // Someone rejoining from a new device: give them their old seat back.
      same.token = randomBytes(18).toString('base64url');
      if (avatarInput !== undefined) same.avatar = this.avatarFor(avatarInput, same, room.isPublic);
      return { ok: true, room, player: same };
    }
    if (room.players.length >= this.maxPlayers(room)) return fail('room_full');
    const player = this.newPlayer(name);
    player.avatar = this.avatarFor(avatarInput, player, room.isPublic);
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
    if (!player || !isPerson(player)) return fail('bad_request');
    room.hostId = player.id;
    room.hostAwaySince = player.connected ? null : this.now();
    this.touch(room);
    return { ok: true };
  }

  // ── Computer and pass-and-play seats ──────────────────────────────────────

  /**
   * The host adds a seat for a table game (Ludo, Chess, cards…): a computer
   * player, or a player sharing the host's device (pass and play).
   */
  addSeat(room: Room, by: string, input: { kind?: unknown; name?: unknown; avatar?: unknown }): Result<{ player: Player }> {
    if (by !== room.hostId) return fail('not_host');
    if (room.mode !== 'lobby' || !room.gameId || !TABLE_GAMES.includes(room.gameId)) return fail('bad_game');
    const cap = Math.min(this.maxPlayers(room), ROOM_GAMES[room.gameId].maxPlayers ?? this.maxPlayers(room));
    if (room.players.length >= cap) return fail('room_full');
    if (input.kind === 'bot') {
      const used = new Set(room.players.map((p) => p.name.toLowerCase()));
      const i = BOT_NAMES.findIndex((n) => !used.has(n.toLowerCase()));
      const player = this.newPlayer(i >= 0 ? BOT_NAMES[i] : `Computer ${room.players.length + 1}`);
      player.bot = true;
      player.connected = true;
      player.avatar = BOT_AVATARS[Math.max(0, i) % BOT_AVATARS.length];
      room.players.push(player);
      this.touch(room);
      return { ok: true, player };
    }
    if (input.kind === 'local') {
      const cleaned = cleanName(input.name);
      if (!cleaned) return fail('bad_name');
      const name = room.isPublic || room.tier === 'clean' ? maskText(cleaned) : cleaned;
      if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return fail('name_taken');
      const player = this.newPlayer(name);
      player.owner = by;
      player.connected = true;
      player.avatar = this.avatarFor(input.avatar, player, room.isPublic);
      room.players.push(player);
      this.touch(room);
      return { ok: true, player };
    }
    return fail('bad_request');
  }

  /** Who sends moves for a seat: the seat itself, or the device that owns it. */
  private controls(room: Room, by: string, seat: string): boolean {
    if (seat === by) return true;
    return room.players.find((p) => p.id === seat)?.owner === by;
  }

  /** Seats this player plays from their device (themselves first). */
  ownedSeats(room: Room, playerId: string): string[] {
    return [playerId, ...room.players.filter((p) => p.owner === playerId).map((p) => p.id)];
  }

  /** The seat a device should show now: whichever of its seats has to act. */
  actingSeat(room: Room, owner: string): string {
    const owned = this.ownedSeats(room, owner);
    if (owned.length === 1 || room.mode !== 'game' || !room.game) return owner;
    const def = ROOM_GAMES[room.game.id];
    const actors = def.actors?.(room.game.state) ?? [];
    const acting = actors.find((a) => owned.includes(a));
    room.focus ??= {};
    if (acting) room.focus[owner] = acting;
    const kept = room.focus[owner];
    return kept && owned.includes(kept) ? kept : owner;
  }

  /**
   * Let one computer player move, if it's their turn. Returns true when the
   * game changed (the caller broadcasts and asks again after a pause).
   */
  botMove(room: Room): boolean {
    if (room.mode !== 'game' || !room.game) return false;
    const def = ROOM_GAMES[room.game.id];
    if (!def.bot) return false;
    const bots = room.players.filter((p) => p.bot);
    const actors = def.actors?.(room.game.state) ?? bots.map((b) => b.id);
    for (const id of actors) {
      if (!bots.some((b) => b.id === id)) continue;
      const action = def.bot(room.game.state, id);
      if (!action) continue;
      const res = this.action(room, id, action);
      if (res.ok && res.changed) return true;
    }
    return false;
  }

  hasBots(room: Room): boolean {
    return room.players.some((p) => p.bot);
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
    // Computer and pass-and-play seats only work in table games.
    if (!TABLE_GAMES.includes(gameId) && room.players.some((p) => !isPerson(p))) return fail('bad_game');
    if (room.players.length < def.minPlayers) return fail('not_enough_players');
    const opts = options && typeof options === 'object' ? (options as Record<string, unknown>) : {};
    const t = this.now();
    const state = def.init({
      players: room.players.map(({ id, name }) => ({ id, name })),
      cards: cardsFor(gameId, this.session(room)),
      seed: randomInt(0, 2 ** 32 - 1),
      options: opts,
      now: t,
    });
    room.mode = 'game';
    room.gameId = gameId;
    room.game = { id: gameId, state };
    room.mirror = null;
    room.playId = randomUUID();
    this.touch(room);
    this.onPlay({ playId: room.playId, room, gameId, players: room.players.length, at: t });
    return { ok: true };
  }

  action(room: Room, by: string, action: unknown, as?: unknown): Result<{ changed: boolean }> {
    if (room.mode !== 'game' || !room.game) return fail('bad_request');
    // Pass and play: a device sends moves for the seat it's showing.
    const seat = typeof as === 'string' && as !== by ? as : by;
    if (!this.controls(room, by, seat)) return fail('bad_request');
    const isHost = by === room.hostId;
    if (!action || typeof action !== 'object' || typeof (action as { type?: unknown }).type !== 'string') return fail('bad_request');
    const def = ROOM_GAMES[room.game.id];
    // The server's clock, never the phone's: trivia speed and deadlines rely on it.
    let stamped = { ...(action as { type: string }), at: this.now() };
    // Clean rooms (Office, Church, public, or Clean chosen) mask profanity in anything typed.
    if (this.session(room).isPublic || room.tier === 'clean') stamped = maskStrings(stamped);
    const next = def.reduce(room.game.state, stamped, seat, isHost);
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
    room.playId = null;
    this.touch(room);
    return { ok: true };
  }

  /**
   * A player reports another. In public rooms, enough separate reports
   * remove the player automatically (never the host: an admin reviews those).
   */
  report(room: Room, by: string, target: unknown, reason: unknown): Result<{ target: Player; autoKick: boolean }> {
    const player = room.players.find((p) => p.id === target);
    if (!player || player.id === by || !isPerson(player) || !(REPORT_REASONS as readonly string[]).includes(reason as string)) return fail('bad_request');
    const reporters = new Set([...(room.reports[player.id] ?? []), by]);
    room.reports[player.id] = [...reporters];
    const others = room.players.filter((p) => p.id !== player.id).length;
    const needed = Math.min(3, Math.max(2, Math.ceil(others / 2)));
    const autoKick = room.isPublic && player.id !== room.hostId && reporters.size >= needed;
    if (autoKick) {
      room.kickedTokens.push(player.token);
      this.remove(room, player.id);
    }
    return { ok: true, target: player, autoKick };
  }

  /** Open public rooms for the lobby, busiest first. */
  listPublic(group?: unknown): PublicRoomInfo[] {
    return [...this.rooms.values()]
      .filter((r) => r.isPublic && (group === undefined || r.group === group))
      .filter((r) => r.players.some((p) => p.id === r.hostId && p.connected) && r.players.length < this.maxPlayers(r))
      .sort((a, b) => b.players.length - a.players.length || b.createdAt - a.createdAt)
      .slice(0, 50)
      .map((r) => ({
        code: r.code,
        group: r.group,
        hostName: r.players.find((p) => p.id === r.hostId)?.name ?? 'Host',
        hostAvatar: r.players.find((p) => p.id === r.hostId)?.avatar ?? defaultAvatar(r.code),
        players: r.players.length,
        maxPlayers: this.maxPlayers(r),
        gameId: r.gameId,
        mode: r.mode,
      }));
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
    const owned = this.ownedSeats(room, playerId);
    const seatId = this.actingSeat(room, playerId);
    const me = room.players.find((p) => p.id === seatId)!;
    return {
      code: room.code,
      me: { id: me.id, name: me.name, avatar: me.avatar, isHost: playerId === room.hostId },
      seats: owned.length > 1 ? { controller: playerId, owned, acting: seatId } : null,
      group: room.group,
      tier: room.tier,
      players: room.players.map((p) => ({
        id: p.id, name: p.name, avatar: p.avatar, connected: p.connected, isHost: p.id === room.hostId,
        ...(p.bot ? { bot: true } : {}), ...(p.owner ? { owner: p.owner } : {}),
      })),
      mode: room.mode,
      gameId: room.gameId,
      game: room.game ? ROOM_GAMES[room.game.id].view(room.game.state, seatId) : null,
      mirror: room.mirror,
      version: room.version,
      isPublic: room.isPublic,
      playId: room.playId,
      serverNow: this.now(),
    };
  }

  /** Pass host on if they've been gone too long; delete abandoned rooms. */
  sweep(): { changed: Room[]; removed: Room[] } {
    const t = this.now();
    const changed: Room[] = [];
    const removed: Room[] = [];
    for (const room of this.rooms.values()) {
      const anyone = room.players.some((p) => p.connected && isPerson(p));
      if (!anyone && t - room.activeAt > this.config.idleRoomMs) {
        this.rooms.delete(room.code);
        removed.push(room);
        continue;
      }
      if (room.hostAwaySince !== null && t - room.hostAwaySince > this.config.hostGraceMs) {
        const next = room.players.find((p) => p.connected && isPerson(p) && p.id !== room.hostId);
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
    // Snapshots from before Phase 4 lack these fields.
    room.isPublic ??= false;
    room.hostUserId ??= null;
    room.playId ??= null;
    room.reports ??= {};
    for (const p of room.players) {
      p.avatar ??= defaultAvatar(p.id);
      p.connected = !isPerson(p);
      p.socketId = null;
    }
    room.hostAwaySince ??= this.now();
    this.rooms.set(room.code, room);
  }

  private session(room: Room): Session {
    return { group: room.group, tier: room.tier, isPublic: room.isPublic };
  }

  private remove(room: Room, playerId: string) {
    // A device's pass-and-play seats go with it.
    room.players = room.players.filter((p) => p.id !== playerId && p.owner !== playerId);
    if (room.hostId === playerId) {
      const next = room.players.find((p) => p.connected && isPerson(p)) ?? room.players.find(isPerson);
      if (next) {
        room.hostId = next.id;
        room.hostAwaySince = next.connected ? null : this.now();
      }
      if (room.mode === 'mirror') {
        room.mode = 'lobby';
        room.mirror = null;
      }
    }
    if (!room.players.some(isPerson)) {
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
    const id = randomUUID().slice(0, 8);
    return { id, name, avatar: defaultAvatar(id), token: randomBytes(18).toString('base64url'), connected: false, socketId: null, joinedAt: this.now() };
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
