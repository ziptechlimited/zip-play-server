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
  /** Joined mid-game and waiting for the host to let them in. */
  watching?: boolean;
  /** Offline for a while (AWAY_MS). */
  away?: boolean;
  /** A computer is playing their turns until they come back (host's choice). */
  standIn?: boolean;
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
  me: {
    id: string;
    name: string;
    avatar: string;
    isHost: boolean;
    /** Playing the current round or match (false while watching: joined late, or not seated). */
    inRound: boolean;
    /** Out of the game and muted by the host until it ends (dead in Mafia). Reactions still work. */
    muted: boolean;
  };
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
  /** Voice/video call link the host shared (WhatsApp, Google Meet or Zoom). Never in public rooms. */
  callLink: string | null;
  /** The host can turn room chat off. */
  chatOn: boolean;
  /** Late joiners: dealt in at the next round automatically, or when the host lets them in. */
  lateJoin: LateJoin;
  /**
   * Host has muted players who are out of the game (dead in Mafia) until it ends.
   * Null when the current game has no one out who could give its secrets away.
   */
  muteOut: boolean | null;
}

export type LateJoin = 'auto' | 'host';

/** Offline this long: shown as away; votes stop waiting for them. */
export const AWAY_MS = 30_000;

/** A room chat message. Sent with `room:chat`, not in RoomView, so game updates stay small. */
export interface ChatMessage {
  id: string;
  /** Player id of the sender (the device's own seat in pass and play). */
  from: string;
  name: string;
  avatar: string;
  text: string;
  at: number;
}

/** `room:chat` payload: the full history (`replace`) after joining, then one message at a time. */
export interface ChatPush {
  messages: ChatMessage[];
  replace?: boolean;
}

/** `room:react` payload: a quick emoji reaction, shown briefly and never stored. */
export interface ReactionPush {
  from: string;
  emoji: string;
}

export const CHAT_MAX_LENGTH = 200;
export const CHAT_HISTORY = 60;
export const REACTIONS = ['😂', '🔥', '👏', '😮', '🤔', '😭'] as const;

/** Call links people can open with one tap. Others are refused so rooms can't spread arbitrary links. */
const CALL_HOSTS = [/^call\.whatsapp\.com$/, /^meet\.google\.com$/, /^([a-z0-9-]+\.)?zoom\.us$/];

/** A clean https call link, or null if it isn't one we allow. */
export function parseCallLink(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw || raw.length > 300) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.username || url.password || (url.port && url.port !== '443')) return null;
  const host = url.hostname.toLowerCase();
  if (!CALL_HOSTS.some((re) => re.test(host))) return null;
  if (url.pathname === '/' || url.pathname === '') return null;
  return `https://${host}${url.pathname}${url.search}`;
}

/** Which app a call link opens, for the button label. */
export function callApp(link: string): 'WhatsApp' | 'Google Meet' | 'Zoom' | 'call' {
  const host = (() => {
    try {
      return new URL(link).hostname;
    } catch {
      return '';
    }
  })();
  if (host === 'call.whatsapp.com') return 'WhatsApp';
  if (host === 'meet.google.com') return 'Google Meet';
  if (host.endsWith('zoom.us')) return 'Zoom';
  return 'call';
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
 * v2: room chat, reactions and call links (v1 apps still play, they just don't see chat).
 * v3: seat reclaim (prevToken, auth, seat_busy), watching late joiners, away players and stand-ins.
 */
export const PROTOCOL_VERSION = 3;
export const MIN_PROTOCOL = 1;

export type RoomError =
  | 'update_required'
  | 'auth_required'
  | 'not_found'
  | 'room_full'
  | 'bad_name'
  | 'name_taken'
  /** That name's seat is still connected (probably you, reconnecting): try again shortly. */
  | 'seat_busy'
  /** You're out of the game and the host muted players who are out until it ends. */
  | 'muted'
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
  /** `prevToken`: this device's old seat in the room, to get it back. `auth`: signed-in players get their seat back on any device. */
  'room:join': { v: number; code: string; name: string; avatar?: string; prevToken?: string; auth?: string };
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
  'chat:send': { text: string };
  'room:react': { emoji: string };
  /** Host only. `null` removes the link. */
  'room:setCall': { link: string | null };
  /** Host only. */
  'room:setChat': { on: boolean };
  /** Host only. */
  'room:setLateJoin': { mode: LateJoin };
  /** Host only: let a watching late joiner play. */
  'room:admit': { playerId: string };
  /** Host only: a computer plays an offline player's turns until they return. */
  'room:standIn': { playerId: string; on: boolean };
  /** Host only: mute chat from players who are out of the game (dead in Mafia) until it ends. */
  'room:muteOut': { on: boolean };
}

/**
 * Server → client: `room:state` (RoomView) after every change, `room:closed` when removed,
 * `room:chat` (ChatPush) and `room:react` (ReactionPush).
 */
export const SERVER_EVENTS = { state: 'room:state', closed: 'room:closed', chat: 'room:chat', react: 'room:react' } as const;

export const ROOM_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export const ROOM_CODE_LENGTH = 4;

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z]/g, '').slice(0, ROOM_CODE_LENGTH);
}
