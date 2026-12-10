// Plays, likes and reports, and the recommendations built from them.
// No names or typed text are stored: only an anonymous device id (so a phone
// can't vote twice), the game, the group type and when.
import mongoose from 'mongoose';
import { CURRENT_PHASE, GROUPS, GROUP_POLICY, gameAllowed, type GameInfo, type GroupType } from './shared/engine';

export type PlayMode = 'online' | 'local' | 'solo';
export const PLAY_MODES: PlayMode[] = ['online', 'local', 'solo'];

export interface PlayRecord {
  id: string;
  deviceId: string;
  gameId: string;
  group: GroupType;
  mode: PlayMode;
  players: number;
  at: number;
}

export interface RatingRecord {
  deviceId: string;
  playId: string;
  gameId: string;
  group: GroupType;
  vote: 1 | -1;
  at: number;
}

export interface ReportRecord {
  roomCode: string;
  isPublic: boolean;
  group: GroupType;
  gameId: string | null;
  reporterName: string;
  targetName: string;
  reason: string;
  autoKicked: boolean;
  at: number;
  /** The reported player's last chat messages, if any. */
  chat?: string[];
}

/** Plays per (game, group, mode, day), counting at most PER_DEVICE_DAY per device. */
export interface PlayAgg {
  gameId: string;
  group: GroupType;
  mode: PlayMode;
  day: string;
  plays: number;
}
export interface RatingAgg {
  gameId: string;
  group: GroupType;
  likes: number;
  dislikes: number;
}
export interface StatsSummary {
  plays: PlayAgg[];
  ratings: RatingAgg[];
  devices: number;
}

/** One phone replaying the same game all day shouldn't dominate the rankings. */
export const PER_DEVICE_DAY = 5;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export interface StatsStore {
  addPlays(plays: PlayRecord[]): Promise<void>;
  rate(r: RatingRecord): Promise<void>;
  summary(since: number): Promise<StatsSummary>;
  addReport(r: ReportRecord): Promise<void>;
  reports(limit: number): Promise<ReportRecord[]>;
}

export function memoryStats(): StatsStore {
  const plays = new Map<string, PlayRecord>();
  const ratings = new Map<string, RatingRecord>();
  const reports: ReportRecord[] = [];
  return {
    async addPlays(list) {
      for (const p of list) if (!plays.has(p.id)) plays.set(p.id, p);
    },
    async rate(r) {
      ratings.set(`${r.deviceId}|${r.playId}`, r);
    },
    async summary(since) {
      const perDevice = new Map<string, number>();
      const agg = new Map<string, PlayAgg>();
      const devices = new Set<string>();
      for (const p of plays.values()) {
        if (p.at < since) continue;
        devices.add(p.deviceId);
        const day = dayOf(p.at);
        const dk = `${p.deviceId}|${p.gameId}|${day}`;
        const n = (perDevice.get(dk) ?? 0) + 1;
        perDevice.set(dk, n);
        if (n > PER_DEVICE_DAY) continue;
        const k = `${p.gameId}|${p.group}|${p.mode}|${day}`;
        const row = agg.get(k) ?? { gameId: p.gameId, group: p.group, mode: p.mode, day, plays: 0 };
        row.plays += 1;
        agg.set(k, row);
      }
      const rAgg = new Map<string, RatingAgg>();
      for (const r of ratings.values()) {
        if (r.at < since) continue;
        const k = `${r.gameId}|${r.group}`;
        const row = rAgg.get(k) ?? { gameId: r.gameId, group: r.group, likes: 0, dislikes: 0 };
        if (r.vote > 0) row.likes += 1;
        else row.dislikes += 1;
        rAgg.set(k, row);
      }
      return { plays: [...agg.values()], ratings: [...rAgg.values()], devices: devices.size };
    },
    async addReport(r) {
      reports.unshift(r);
      reports.length = Math.min(reports.length, 1000);
    },
    async reports(limit) {
      return reports.slice(0, limit);
    },
  };
}

const Play = mongoose.model(
  'Play',
  new mongoose.Schema({
    _id: String,
    deviceId: { type: String, index: true },
    gameId: String,
    group: String,
    mode: String,
    players: Number,
    at: { type: Date, index: true },
  }),
);
const Rating = mongoose.model(
  'Rating',
  new mongoose.Schema({
    deviceId: String,
    playId: String,
    gameId: String,
    group: String,
    vote: Number,
    at: { type: Date, index: true },
  }).index({ deviceId: 1, playId: 1 }, { unique: true }),
);
const Report = mongoose.model(
  'Report',
  new mongoose.Schema({
    roomCode: String,
    isPublic: Boolean,
    group: String,
    gameId: String,
    reporterName: String,
    targetName: String,
    reason: String,
    autoKicked: Boolean,
    chat: { type: [String], default: undefined },
    at: { type: Date, index: true },
  }),
);

/** Requires an open mongoose connection (see mongoStore). */
export function mongoStats(): StatsStore {
  return {
    async addPlays(list) {
      if (!list.length) return;
      await Play.bulkWrite(
        list.map((p) => ({
          updateOne: { filter: { _id: p.id }, update: { $setOnInsert: { ...p, _id: p.id, at: new Date(p.at) } }, upsert: true },
        })),
        { ordered: false },
      );
    },
    async rate(r) {
      await Rating.updateOne({ deviceId: r.deviceId, playId: r.playId }, { $set: { ...r, at: new Date(r.at) } }, { upsert: true });
    },
    async summary(since) {
      const sinceDate = new Date(since);
      const [plays, ratings, devices] = await Promise.all([
        Play.aggregate<PlayAgg>([
          { $match: { at: { $gte: sinceDate } } },
          { $addFields: { day: { $dateToString: { format: '%Y-%m-%d', date: '$at' } } } },
          {
            $group: {
              _id: { d: '$deviceId', g: '$gameId', grp: '$group', m: '$mode', day: '$day' },
              n: { $sum: 1 },
            },
          },
          {
            $group: {
              _id: { g: '$_id.g', grp: '$_id.grp', m: '$_id.m', day: '$_id.day' },
              plays: { $sum: { $min: ['$n', PER_DEVICE_DAY] } },
            },
          },
          { $project: { _id: 0, gameId: '$_id.g', group: '$_id.grp', mode: '$_id.m', day: '$_id.day', plays: 1 } },
        ]),
        Rating.aggregate<RatingAgg>([
          { $match: { at: { $gte: sinceDate } } },
          {
            $group: {
              _id: { g: '$gameId', grp: '$group' },
              likes: { $sum: { $cond: [{ $gt: ['$vote', 0] }, 1, 0] } },
              dislikes: { $sum: { $cond: [{ $lt: ['$vote', 0] }, 1, 0] } },
            },
          },
          { $project: { _id: 0, gameId: '$_id.g', group: '$_id.grp', likes: 1, dislikes: 1 } },
        ]),
        Play.distinct('deviceId', { at: { $gte: sinceDate } }),
      ]);
      return { plays, ratings, devices: devices.length };
    },
    async addReport(r) {
      await Report.create({ ...r, at: new Date(r.at) });
    },
    async reports(limit) {
      const docs = await Report.find().sort({ at: -1 }).limit(limit).lean();
      return docs.map((d) => ({ ...(d as unknown as ReportRecord), at: new Date(d.at as Date).getTime() }));
    },
  };
}

// ── Recommendations ───────────────────────────────────────────────────────

export interface Recommendation {
  gameId: string;
  score: number;
  plays: number;
  likes: number;
  dislikes: number;
  likePercent: number | null;
  reason: string | null;
}

const DAY = 86_400_000;
const HALF_LIFE_DAYS = 30;

/**
 * Rank the games a group can play. Blends how much this group plays each
 * game (recent plays count more), how much they like it, a little of what
 * other groups enjoy, and the catalog's default order (which wins until
 * there's enough data).
 */
export function recommend(summary: StatsSummary, catalog: GameInfo[], group: GroupType, now: number): Recommendation[] {
  const session = { group, tier: 'clean' as const, isPublic: false };
  const games = catalog.filter((g) => g.phase <= CURRENT_PHASE && g.id !== 'toolkit' && gameAllowed(g, session));
  const label = GROUP_POLICY[group].label;

  const decayed = (gameId: string, inGroup: boolean | null) =>
    summary.plays
      .filter((p) => p.gameId === gameId && (inGroup === null || (p.group === group) === inGroup))
      .reduce((sum, p) => sum + p.plays * 0.5 ** ((now - Date.parse(p.day)) / DAY / HALF_LIFE_DAYS), 0);
  const raw = (gameId: string, from: number) =>
    summary.plays.filter((p) => p.gameId === gameId && p.group === group && Date.parse(p.day) >= from).reduce((s, p) => s + p.plays, 0);
  const votes = (gameId: string, inGroup: boolean) =>
    summary.ratings
      .filter((r) => r.gameId === gameId && (r.group === group) === inGroup)
      .reduce((a, r) => ({ likes: a.likes + r.likes, dislikes: a.dislikes + r.dislikes }), { likes: 0, dislikes: 0 });

  const rows = games.map((g, i) => {
    const own = votes(g.id, true);
    const other = votes(g.id, false);
    // Lean on other groups' opinions until this group has voted enough.
    const weight = Math.min(1, (own.likes + own.dislikes) / 10);
    const likes = own.likes + (1 - weight) * other.likes * 0.5;
    const dislikes = own.dislikes + (1 - weight) * other.dislikes * 0.5;
    const likeRate = (likes + 2) / (likes + dislikes + 3);
    const popularity = Math.log1p(decayed(g.id, true) + 0.25 * decayed(g.id, false));
    const prior = 0.6 * (1 - i / games.length);
    const recent = raw(g.id, now - 7 * DAY);
    const before = raw(g.id, now - 28 * DAY) - recent;
    const ownVotes = own.likes + own.dislikes;
    return {
      gameId: g.id,
      score: popularity * (0.5 + likeRate) + prior,
      plays: raw(g.id, now - 90 * DAY),
      likes: own.likes,
      dislikes: own.dislikes,
      likePercent: ownVotes > 0 ? Math.round((100 * own.likes) / ownVotes) : null,
      trending: recent >= 5 && recent > (before / 3) * 1.5,
      loved: ownVotes >= 5 && own.likes / ownVotes >= 0.8,
      popularElsewhere: decayed(g.id, false) >= 10,
    };
  });
  rows.sort((a, b) => b.score - a.score);
  const topPlays = Math.max(0, ...rows.map((r) => r.plays));
  return rows.map(({ trending, loved, popularElsewhere, ...r }) => ({
    ...r,
    score: Math.round(r.score * 1000) / 1000,
    reason:
      r.plays >= 5 && r.plays === topPlays ? `Most played by ${label} groups`
      : trending ? 'Trending this week'
      : loved ? `Loved by ${label} groups`
      : r.plays >= 5 ? `Popular with ${label} groups`
      : popularElsewhere ? 'Popular with other groups'
      : null,
  }));
}

/** Admin view: plays and votes per game, split by group and mode, plus a daily series. */
export function adminReport(summary: StatsSummary, catalog: GameInfo[], days: number, now: number) {
  const games = catalog.filter((g) => g.phase <= CURRENT_PHASE);
  const byGame = games
    .map((g) => {
      const plays = summary.plays.filter((p) => p.gameId === g.id);
      const ratings = summary.ratings.filter((r) => r.gameId === g.id);
      const groups = Object.fromEntries(
        GROUPS.map((grp) => [
          grp,
          {
            plays: plays.filter((p) => p.group === grp).reduce((s, p) => s + p.plays, 0),
            likes: ratings.filter((r) => r.group === grp).reduce((s, r) => s + r.likes, 0),
            dislikes: ratings.filter((r) => r.group === grp).reduce((s, r) => s + r.dislikes, 0),
          },
        ]),
      );
      const likes = ratings.reduce((s, r) => s + r.likes, 0);
      const dislikes = ratings.reduce((s, r) => s + r.dislikes, 0);
      return {
        gameId: g.id,
        name: g.name,
        plays: plays.reduce((s, p) => s + p.plays, 0),
        likes,
        dislikes,
        likePercent: likes + dislikes > 0 ? Math.round((100 * likes) / (likes + dislikes)) : null,
        groups,
        modes: Object.fromEntries(PLAY_MODES.map((m) => [m, plays.filter((p) => p.mode === m).reduce((s, p) => s + p.plays, 0)])),
      };
    })
    .sort((a, b) => b.plays - a.plays || (b.likePercent ?? -1) - (a.likePercent ?? -1));
  const daily: { day: string; plays: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = dayOf(now - i * DAY);
    daily.push({ day, plays: summary.plays.filter((p) => p.day === day).reduce((s, p) => s + p.plays, 0) });
  }
  return {
    days,
    totals: {
      plays: byGame.reduce((s, g) => s + g.plays, 0),
      likes: byGame.reduce((s, g) => s + g.likes, 0),
      dislikes: byGame.reduce((s, g) => s + g.dislikes, 0),
      devices: summary.devices,
    },
    groups: Object.fromEntries(GROUPS.map((grp) => [grp, summary.plays.filter((p) => p.group === grp).reduce((s, p) => s + p.plays, 0)])),
    modes: Object.fromEntries(PLAY_MODES.map((m) => [m, summary.plays.filter((p) => p.mode === m).reduce((s, p) => s + p.plays, 0)])),
    games: byGame,
    daily,
  };
}
