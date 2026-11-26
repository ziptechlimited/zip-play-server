// Facilitator toolkit: team splitter, "who's next" spinner, scoreboard.
import { randInt, shuffle } from './rng';
import type { TeamScore } from './timedTeams';

/** Shuffle names and deal them round-robin into `teamCount` teams. */
export function splitTeams(names: readonly string[], teamCount: number, seed: number): { teams: string[][]; rng: number } {
  const n = Math.max(1, Math.floor(teamCount));
  const r = shuffle(names, seed);
  const teams: string[][] = Array.from({ length: n }, () => []);
  r.items.forEach((name, i) => teams[i % n].push(name));
  return { teams, rng: r.state };
}

/** Pick a random index in [0, count). */
export function spin(count: number, seed: number): { index: number; rng: number } {
  const r = randInt(seed, count);
  return { index: r.value, rng: r.state };
}

export interface ScoreboardState {
  teams: TeamScore[];
}

export type ScoreboardAction =
  | { type: 'add'; team: number; delta: number }
  | { type: 'reset' }
  | { type: 'setTeams'; names: string[] };

export function initScoreboard(names: string[]): ScoreboardState {
  return { teams: names.map((name) => ({ name, score: 0 })) };
}

export function scoreboardReducer(s: ScoreboardState, a: ScoreboardAction): ScoreboardState {
  switch (a.type) {
    case 'add':
      if (a.team < 0 || a.team >= s.teams.length) return s;
      return { teams: s.teams.map((t, i) => (i === a.team ? { ...t, score: t.score + a.delta } : t)) };
    case 'reset':
      return { teams: s.teams.map((t) => ({ ...t, score: 0 })) };
    case 'setTeams':
      // Keep scores for names that already existed.
      return {
        teams: a.names.map((name) => ({ name, score: s.teams.find((t) => t.name === name)?.score ?? 0 })),
      };
  }
}
