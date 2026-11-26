// Timed team rounds: Charades, Forbidden Words, Draw It, 5-Second Challenge.
// Pure reducer. Time comes in on actions (`now`, ms) so the state stays
// deterministic; the UI sends `timeUp` when the clock runs out.
import { shuffle } from './rng';

export type MarkResult = 'correct' | 'pass' | 'foul';
export type TimedPhase = 'ready' | 'playing' | 'judging' | 'roundOver' | 'gameOver';

export interface TimedTeamsConfig {
  roundSeconds: number;
  /** null = draw cards until time runs out. */
  maxCardsPerRound: number | null;
  /** After time runs out, the host still judges the last card (5-Second Challenge). */
  judgeAfterTime: boolean;
  roundsPerTeam: number;
  scoring: { correct: number; pass: number; foul: number };
}

export interface TeamScore {
  name: string;
  score: number;
}

export interface TimedTeamsState {
  game: string;
  config: TimedTeamsConfig;
  phase: TimedPhase;
  teams: TeamScore[];
  teamIndex: number;
  /** 1-based; increments when every team has had a turn. */
  round: number;
  order: string[];
  cursor: number;
  currentCardId: string | null;
  roundEndsAt: number | null;
  roundLog: { cardId: string; result: MarkResult }[];
  rng: number;
}

export type TimedTeamsAction =
  | { type: 'startRound'; now: number }
  | { type: 'mark'; result: MarkResult }
  | { type: 'timeUp' }
  | { type: 'endRound' }
  | { type: 'nextTurn' }
  | { type: 'adjustScore'; team: number; delta: number };

export interface TimedTeamsInit {
  game: string;
  config: TimedTeamsConfig;
  teams: string[];
  cardIds: string[];
  seed: number;
}

export function initTimedTeams(init: TimedTeamsInit): TimedTeamsState {
  const shuffled = shuffle(init.cardIds, init.seed);
  return {
    game: init.game,
    config: init.config,
    phase: 'ready',
    teams: init.teams.map((name) => ({ name, score: 0 })),
    teamIndex: 0,
    round: 1,
    order: shuffled.items,
    cursor: 0,
    currentCardId: null,
    roundEndsAt: null,
    roundLog: [],
    rng: shuffled.state,
  };
}

function draw(s: TimedTeamsState): TimedTeamsState {
  if (s.order.length === 0) return { ...s, currentCardId: null };
  let { order, cursor, rng } = s;
  if (cursor >= order.length) {
    const r = shuffle(order, rng);
    order = r.items;
    rng = r.state;
    cursor = 0;
  }
  return { ...s, order, rng, cursor: cursor + 1, currentCardId: order[cursor] };
}

function endRound(s: TimedTeamsState): TimedTeamsState {
  return { ...s, phase: 'roundOver', currentCardId: null, roundEndsAt: null };
}

export function timedTeamsReducer(s: TimedTeamsState, a: TimedTeamsAction): TimedTeamsState {
  switch (a.type) {
    case 'startRound': {
      if (s.phase !== 'ready') return s;
      const next = draw({ ...s, phase: 'playing', roundLog: [], roundEndsAt: a.now + s.config.roundSeconds * 1000 });
      return next.currentCardId === null ? endRound(next) : next;
    }
    case 'mark': {
      if ((s.phase !== 'playing' && s.phase !== 'judging') || s.currentCardId === null) return s;
      const delta = s.config.scoring[a.result];
      const teams = s.teams.map((t, i) => (i === s.teamIndex ? { ...t, score: t.score + delta } : t));
      const roundLog = [...s.roundLog, { cardId: s.currentCardId, result: a.result }];
      const marked = { ...s, teams, roundLog };
      const max = s.config.maxCardsPerRound;
      if (s.phase === 'judging' || (max !== null && roundLog.length >= max)) return endRound(marked);
      return draw(marked);
    }
    case 'timeUp': {
      if (s.phase !== 'playing') return s;
      if (s.config.judgeAfterTime && s.currentCardId !== null) return { ...s, phase: 'judging', roundEndsAt: null };
      return endRound(s);
    }
    case 'endRound':
      return s.phase === 'playing' || s.phase === 'judging' ? endRound(s) : s;
    case 'nextTurn': {
      if (s.phase !== 'roundOver') return s;
      let teamIndex = s.teamIndex + 1;
      let round = s.round;
      if (teamIndex >= s.teams.length) {
        teamIndex = 0;
        round += 1;
      }
      if (round > s.config.roundsPerTeam) return { ...s, phase: 'gameOver', roundLog: [] };
      return { ...s, phase: 'ready', teamIndex, round, roundLog: [] };
    }
    case 'adjustScore': {
      if (a.team < 0 || a.team >= s.teams.length) return s;
      return { ...s, teams: s.teams.map((t, i) => (i === a.team ? { ...t, score: t.score + a.delta } : t)) };
    }
  }
}

/** Ranked leaderboard; ties share a position. */
export function leaderboard(teams: readonly TeamScore[]): (TeamScore & { place: number })[] {
  const sorted = [...teams].sort((x, y) => y.score - x.score);
  return sorted.map((t) => ({ ...t, place: sorted.findIndex((u) => u.score === t.score) + 1 }));
}
