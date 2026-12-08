// Wire protocol between clients (web + Flutter) and the room server.
// Flutter mirrors these shapes in mobile/lib/room/protocol.dart.
import type { GroupType, Tier } from '../types';

export type RoomMode = 'lobby' | 'game' | 'mirror';

export interface PlayerInfo {
  id: string;
  name: string;
  /** 'a:<preset id>' or a photo URL (see avatars.ts). */
  avatar: string;
  connected: boolean;
  isHost: boolean;
  /** A computer player. */
  bot?: boolean;
  /** Pass and play: played on this player's device. */
  owner?: string;
}

/** Read-only snapshot of a host game, for players watching the host's screen. */
export interface MirrorView {
  gameId: string;
  title: string;
  /** Short status line, e.g. "Team 2's turn" or "Ada is in the hot seat". */
  headline: string;
  /** The card, when it is fair for watchers to see it. */
  card: { text: string; label?: string; options?: string[]; banned?: string[]; answer?: string } | null;
  /** A card is in play but hidden from watchers (e.g. Forbidden Words). */
  cardHidden: boolean;
  /** Time left when the host sent this; watchers count down locally. */
  remainingMs: number | null;
  scores: { name: string; score: number; active: boolean }[];
  /** Cards already played this round, so everyone can check the scoring. */
  log: { text: string; result: 'correct' | 'pass' | 'foul' }[];
}

export interface RoomView {
  code: string;
  /** The seat you're playing right now (with pass and play, whichever seat's turn it is). */
  me: { id: string; name: string; avatar: string; isHost: boolean };
  /** Pass and play: this device plays several seats; send actions `as` me.id. */
  seats?: { controller: string; owned: string[]; acting: string } | null;
  group: GroupType;
  tier: Tier;
  players: PlayerInfo[];
  mode: RoomMode;
  /** Selected or running game (room game id, or host game id in mirror mode). */
  gameId: string | null;
  /** The running room game, as `view(state, me)`. */
  game: unknown;
  mirror: MirrorView | null;
  version: number;
  /** Public rooms are listed for strangers and always Clean. */
  isPublic: boolean;
  /** Id of the current game play (for 👍/👎 ratings), or null. */
  playId: string | null;
  /** Server clock when this view was sent, so timers line up across phones. */
  serverNow: number;
}

/** Listed in the public lobby. */
export interface PublicRoomInfo {
  code: string;
  group: GroupType;
  hostName: string;
  /** Always a preset (public rooms never show photos). */
  hostAvatar: string;
  players: number;
  maxPlayers: number;
  gameId: string | null;
  mode: RoomMode;
}

export const REPORT_REASONS = ['offensive', 'spam', 'cheating', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/**
 * Wire-protocol version. Clients send it when they create, join or resume.
 * Bump PROTOCOL_VERSION for any change older clients can't handle, and raise
 * MIN_PROTOCOL when the server stops supporting them: those apps are told to update.
 */
export const PROTOCOL_VERSION = 1;
export const MIN_PROTOCOL = 1;

export type RoomError =
  | 'update_required'
  | 'auth_required'
  | 'not_found'
  | 'room_full'
  | 'bad_name'
  | 'name_taken'
  | 'bad_token'
  | 'not_host'
  | 'bad_game'
  | 'not_enough_players'
  | 'rate_limited'
  | 'kicked'
  | 'bad_request';

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; error: RoomError };

export interface JoinResult {
  code: string;
  playerId: string;
  token: string;
}

/** Client → server events and their payloads. Every event takes an ack callback. */
export interface ClientEvents {
  'room:create': { v: number; name: string; avatar?: string; group: GroupType; tier: Tier; gameId?: string | null; public?: boolean; auth?: string };
  'room:join': { v: number; code: string; name: string; avatar?: string };
  'room:resume': { v: number; code: string; token: string };
  'room:leave': Record<string, never>;
  'room:kick': { playerId: string };
  'room:makeHost': { playerId: string };
  'room:select': { gameId: string | null };
  'game:start': { gameId: string; options?: Record<string, unknown> };
  'game:action': { action: { type: string; [k: string]: unknown }; as?: string };
  'room:addSeat': { kind: 'bot' | 'local'; name?: string; avatar?: string };
  'game:end': Record<string, never>;
  'mirror:update': { view: MirrorView };
  'mirror:stop': Record<string, never>;
  'room:report': { playerId: string; reason: ReportReason };
}

/** Server → client: `room:state` (RoomView) after every change, `room:closed` when removed. */
export const SERVER_EVENTS = { state: 'room:state', closed: 'room:closed' } as const;

export const ROOM_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export const ROOM_CODE_LENGTH = 4;

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z]/g, '').slice(0, ROOM_CODE_LENGTH);
}
