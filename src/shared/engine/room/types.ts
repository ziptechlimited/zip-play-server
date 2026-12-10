import type { Card } from '../types';

export interface RoomPlayer {
  id: string;
  name: string;
}

export interface RoomCtx {
  players: RoomPlayer[];
  /** Already filtered for the room's group + tier. */
  cards: Card[];
  seed: number;
  options: Record<string, unknown>;
  /** Server time (ms) when the game starts. Actions carry the server's `at` too. */
  now?: number;
}

/** Server-stamped time on an action (clients can't set it). */
export const actionTime = (a: object) => {
  const at = (a as { at?: unknown }).at;
  return typeof at === 'number' ? at : 0;
};

/**
 * A game played on everyone's device. The server holds the state and is the
 * only thing that calls these; clients only ever see `view(state, me)`.
 */
export interface RoomGameDef<S = any, A extends { type: string } = any> {
  id: string;
  minPlayers: number;
  init(ctx: RoomCtx): S;
  /** Apply an action from player `by`. Return the same object to ignore it. */
  reduce(s: S, a: A, by: string, isHost: boolean): S;
  /** Roster changed (join / leave / kick). Removed players must be dropped from the round. */
  syncPlayers(s: S, players: RoomPlayer[]): S;
  /** Everything `playerId` is allowed to see. Never leak secrets here. */
  view(s: S, playerId: string): unknown;
  /** Seats the game uses; anyone past this watches. */
  maxPlayers?: number;
  /**
   * Who has to act right now (turn-based games). Used to show the right seat
   * when several players share one phone, and to wake computer players.
   */
  actors?(s: S): string[];
  /**
   * A computer player's next move, or null when it has nothing to do.
   * Must be deterministic (same state → same move) so the phone's port agrees.
   */
  bot?(s: S, playerId: string): A | null;
  /** Who is playing the current round or match (others watch until the next one). Defaults to everyone. */
  participants?(s: S): string[];
  /** Players the game is waiting on right now (votes, answers, a clue turn). */
  waitingOn?(s: S): string[];
  /**
   * The host action that moves the game on without them (close the vote, skip the turn…).
   * The room applies it when everyone it's waiting on has been offline for a while.
   */
  unstick?(s: S): { type: string } | null;
  /**
   * Players out of the game who can still see its secrets (dead in Mafia), so the host
   * can mute their chat until it ends. Empty once the game is over.
   */
  out?(s: S): string[];
}

export const ids = (players: RoomPlayer[]) => players.map((p) => p.id);

export function tallyVotes(votes: Record<string, string | number>): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const target of Object.values(votes)) counts.set(String(target), (counts.get(String(target)) ?? 0) + 1);
  // Ties break by plain code-unit order (not localeCompare) so the Dart port matches exactly.
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function withoutKeys<T>(rec: Record<string, T>, drop: (key: string, value: T) => boolean): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) if (!drop(k, v)) out[k] = v;
  return out;
}

/** Next index round a table of n seats, skipping none. */
export const nextSeat = (i: number, n: number) => (n > 0 ? (i + 1) % n : 0);

/** Integer option clamped to [lo, hi], or the default. */
export function optInt(v: unknown, dflt: number, lo: number, hi: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt;
}
