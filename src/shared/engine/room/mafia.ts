// Mafia (Village & Spies for clean groups): secret roles, a night where the
// mafia pick a victim, the doctor protects someone and the detective checks
// someone, then a day of arguing and a vote. The app narrates every step.
// Roles: mafia, doctor, detective, villager. Mobile port: lib/engine/room/mafia.dart.
import { shuffle } from '../rng';
import type { RoomCtx, RoomGameDef, RoomPlayer } from './types';
import { ids, tallyVotes, withoutKeys } from './types';

export type MafiaRole = 'mafia' | 'doctor' | 'detective' | 'villager';
export type MafiaPhase = 'roles' | 'night' | 'morning' | 'day' | 'verdict' | 'over';

export interface MafiaState {
  phase: MafiaPhase;
  night: number;
  roster: string[];
  /** Everyone dealt into this game (alive or not). */
  players: string[];
  roles: Record<string, MafiaRole>;
  alive: string[];
  ready: string[];
  /** Night choices: mafia votes, doctor's save, detective's check. */
  kills: Record<string, string>;
  save: string | null;
  check: string | null;
  /** The doctor can't protect the same person two nights running. */
  lastSave: string | null;
  checks: { target: string; mafia: boolean }[];
  /** Morning news. */
  killed: string | null;
  saved: boolean;
  votes: Record<string, string>;
  eliminated: string | null;
  winner: 'village' | 'mafia' | null;
  rng: number;
}

export type MafiaAction =
  | { type: 'ready' }
  | { type: 'night'; target: string }
  | { type: 'endNight' }
  | { type: 'vote'; target: string }
  | { type: 'closeVote' }
  | { type: 'next' }
  | { type: 'rematch' };

export function dealRoles(n: number): MafiaRole[] {
  const mafia = n >= 10 ? 3 : n >= 7 ? 2 : 1;
  const roles: MafiaRole[] = Array(mafia).fill('mafia');
  if (n >= 4) roles.push('doctor');
  if (n >= 5) roles.push('detective');
  while (roles.length < n) roles.push('villager');
  return roles;
}

function deal(players: string[], seed: number, roster: string[]): MafiaState {
  const r = shuffle(dealRoles(players.length), seed);
  return {
    phase: 'roles', night: 0, roster, players, roles: Object.fromEntries(players.map((p, i) => [p, r.items[i]])),
    alive: players, ready: [], kills: {}, save: null, check: null, lastSave: null, checks: [], killed: null, saved: false,
    votes: {}, eliminated: null, winner: null, rng: r.state,
  };
}

const living = (s: MafiaState, role: MafiaRole) => s.alive.filter((p) => s.roles[p] === role);

function winnerOf(s: MafiaState): 'village' | 'mafia' | null {
  const mafia = living(s, 'mafia').length;
  if (mafia === 0) return 'village';
  if (mafia >= s.alive.length - mafia) return 'mafia';
  return null;
}

function startNight(s: MafiaState): MafiaState {
  return { ...s, phase: 'night', night: s.night + 1, kills: {}, save: null, check: null, killed: null, saved: false, votes: {}, eliminated: null };
}

/** Night roles still to choose. */
function nightWaiting(s: MafiaState): string[] {
  const out = living(s, 'mafia').filter((p) => !(p in s.kills));
  if (living(s, 'doctor').length && s.save === null) out.push(...living(s, 'doctor'));
  if (living(s, 'detective').length && s.check === null) out.push(...living(s, 'detective'));
  return out;
}

function endNight(s: MafiaState): MafiaState {
  const tally = tallyVotes(s.kills);
  // The mafia's most-voted target (first alphabetically if they split evenly).
  const target = tally.length ? tally[0].key : null;
  const saved = !!target && target === s.save;
  const killed = target && !saved ? target : null;
  const checks = s.check && living(s, 'detective').length ? [...s.checks, { target: s.check, mafia: s.roles[s.check] === 'mafia' }] : s.checks;
  const alive = killed ? s.alive.filter((p) => p !== killed) : s.alive;
  const next: MafiaState = { ...s, phase: 'morning', killed, saved, checks, alive, lastSave: s.save };
  const winner = winnerOf(next);
  return winner ? { ...next, phase: 'over', winner } : next;
}

function closeVote(s: MafiaState): MafiaState {
  const tally = tallyVotes(s.votes);
  const eliminated = tally.length && (tally.length === 1 || tally[1].count < tally[0].count) ? tally[0].key : null;
  const alive = eliminated ? s.alive.filter((p) => p !== eliminated) : s.alive;
  const next: MafiaState = { ...s, phase: 'verdict', eliminated, alive };
  const winner = winnerOf(next);
  return winner ? { ...next, phase: 'over', winner } : next;
}

function settle(s: MafiaState): MafiaState {
  if (s.phase === 'roles' && s.players.every((p) => s.ready.includes(p) || !s.alive.includes(p))) return startNight(s);
  if (s.phase === 'night' && nightWaiting(s).length === 0) return endNight(s);
  if (s.phase === 'day' && s.alive.every((p) => p in s.votes)) return closeVote(s);
  return s;
}

export const mafia: RoomGameDef<MafiaState, MafiaAction> = {
  id: 'mafia',
  minPlayers: 5,
  participants: (s) => s.players,
  waitingOn(s) {
    if (s.phase === 'roles') return s.alive.filter((p) => !s.ready.includes(p));
    if (s.phase === 'night') return nightWaiting(s);
    if (s.phase === 'day') return s.alive.filter((p) => !(p in s.votes));
    return [];
  },
  unstick: (s) => (s.phase === 'roles' ? { type: 'next' } : s.phase === 'night' ? { type: 'endNight' } : s.phase === 'day' ? { type: 'closeVote' } : null),

  init(ctx: RoomCtx) {
    const players = ids(ctx.players);
    return deal(players, ctx.seed, players);
  },

  reduce(s, a, by, isHost) {
    const alive = s.alive.includes(by);
    const role = s.roles[by];
    switch (a.type) {
      case 'ready':
        if (s.phase !== 'roles' || !alive || s.ready.includes(by)) return s;
        return settle({ ...s, ready: [...s.ready, by] });
      case 'night': {
        if (s.phase !== 'night' || !alive || !s.alive.includes(a.target)) return s;
        if (role === 'mafia') {
          if (s.roles[a.target] === 'mafia') return s;
          return settle({ ...s, kills: { ...s.kills, [by]: a.target } });
        }
        if (role === 'doctor') {
          if (s.save !== null || a.target === s.lastSave) return s;
          return settle({ ...s, save: a.target });
        }
        if (role === 'detective') {
          if (s.check !== null || a.target === by) return s;
          return settle({ ...s, check: a.target });
        }
        return s;
      }
      case 'endNight':
        return isHost && s.phase === 'night' ? endNight(s) : s;
      case 'next':
        if (!isHost) return s;
        if (s.phase === 'roles') return startNight(s);
        if (s.phase === 'morning') return { ...s, phase: 'day', votes: {} };
        if (s.phase === 'verdict') return startNight(s);
        return s;
      case 'vote':
        if (s.phase !== 'day' || !alive || !s.alive.includes(a.target) || a.target === by) return s;
        return settle({ ...s, votes: { ...s.votes, [by]: a.target } });
      case 'closeVote':
        return isHost && s.phase === 'day' ? closeVote(s) : s;
      case 'rematch': {
        if (!isHost || s.phase !== 'over' || s.roster.length < mafia.minPlayers) return s;
        return deal(s.roster, s.rng, s.roster);
      }
    }
    return s;
  },

  syncPlayers(s, players: RoomPlayer[]) {
    const roster = ids(players);
    const gone = (p: string) => !roster.includes(p);
    if (!s.players.some(gone)) return { ...s, roster };
    // Leavers are out of the game (their role is revealed at the end as usual).
    const next: MafiaState = {
      ...s,
      roster,
      alive: s.alive.filter((p) => !gone(p)),
      ready: s.ready.filter((p) => !gone(p)),
      kills: withoutKeys(s.kills, (k, v) => gone(k) || gone(v)),
      votes: withoutKeys(s.votes, (k, v) => gone(k) || gone(v)),
      save: s.save && gone(s.save) ? null : s.save,
      check: s.check && gone(s.check) ? null : s.check,
    };
    if (s.phase === 'over') return next;
    const winner = winnerOf(next);
    return winner ? { ...next, phase: 'over', winner } : settle(next);
  },

  actors(s) {
    if (s.phase === 'roles') return s.alive.filter((p) => !s.ready.includes(p));
    if (s.phase === 'night') return nightWaiting(s);
    if (s.phase === 'day') return s.alive.filter((p) => !(p in s.votes));
    return [];
  },

  // The dead see every role, so the host can stop them telling the living.
  out: (s) => (s.phase === 'over' ? [] : s.players.filter((p) => !s.alive.includes(p))),

  view(s, me): MafiaView {
    const role = s.roles[me] ?? null;
    const alive = s.alive.includes(me);
    // Late joiners watching from outside the game see only what's public until it's over.
    const everything = s.phase === 'over' || (!alive && s.players.includes(me));
    const mafiaTeam = role === 'mafia' || everything ? s.players.filter((p) => s.roles[p] === 'mafia') : [];
    const revealed: Record<string, MafiaRole> = {};
    // Roles everyone may see: the dead's (once out), plus your own; the dead and the finished game see all.
    for (const p of s.players) {
      if (everything || p === me || !s.alive.includes(p) || mafiaTeam.includes(p)) revealed[p] = s.roles[p];
    }
    const nightRole = s.phase === 'night' && alive ? role : null;
    return {
      phase: s.phase,
      night: s.night,
      players: s.players,
      alive: s.alive,
      myRole: role,
      roles: revealed,
      ready: s.ready,
      // Night: only your own team's choices; the waiting count hides who is who.
      myTarget: nightRole === 'mafia' ? s.kills[me] ?? null : nightRole === 'doctor' ? s.save : nightRole === 'detective' ? s.check : null,
      mafiaVotes: nightRole === 'mafia' ? s.kills : null,
      lastSave: role === 'doctor' ? s.lastSave : null,
      checks: role === 'detective' || everything ? s.checks : [],
      waiting: s.phase === 'night' ? nightWaiting(s).length : 0,
      killed: s.phase === 'night' || s.phase === 'roles' ? null : s.killed,
      saved: s.phase === 'morning' || s.phase === 'day' ? s.saved : false,
      votes: s.votes,
      eliminated: s.eliminated,
      winner: s.winner,
    };
  },
};

export interface MafiaView {
  phase: MafiaPhase;
  night: number;
  players: string[];
  alive: string[];
  myRole: MafiaRole | null;
  /** Roles you're allowed to know. */
  roles: Record<string, MafiaRole>;
  ready: string[];
  myTarget: string | null;
  /** Fellow mafia's picks during the night (mafia only). */
  mafiaVotes: Record<string, string> | null;
  lastSave: string | null;
  checks: { target: string; mafia: boolean }[];
  /** Night choices still outstanding (a number, so nobody learns who's who). */
  waiting: number;
  killed: string | null;
  saved: boolean;
  votes: Record<string, string>;
  eliminated: string | null;
  winner: 'village' | 'mafia' | null;
}
