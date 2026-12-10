import { createServer } from 'node:http';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Server } from 'socket.io';
import { GROUPS, normalizeCode, type GroupType } from './shared/engine';
import { randomUUID } from 'node:crypto';
import { Auth, bearer, googleVerifier, memoryUsers, type GoogleVerifier, type PublicUser, type UserStore } from './auth';
import { FEEDBACK_KINDS, memoryFeedback, parseFeedback, type FeedbackKind, type FeedbackStore } from './feedback';
import { cloudinaryPhotos, type PhotoStore } from './photos';
import type { Config } from './config';
import { bundle } from './content';
import { RateLimiter } from './ratelimit';
import { RoomManager } from './rooms';
import { wireSockets } from './sockets';
import { PLAY_MODES, adminReport, memoryStats, recommend, type PlayRecord, type StatsStore } from './stats';
import { memoryStore, type RoomStore } from './store';

export interface Stores {
  rooms: RoomStore;
  stats: StatsStore;
  users: UserStore;
  feedback: FeedbackStore;
}

/** Outside services, replaceable in tests. */
export interface Services {
  photos: PhotoStore;
  google: GoogleVerifier | null;
}

const DAY = 86_400_000;
const RECS_TTL = 5 * 60_000;
const gameIds = new Set(bundle.games.map((g) => g.id));
const isGroup = (g: unknown): g is GroupType => typeof g === 'string' && (GROUPS as string[]).includes(g);

export async function createApp(config: Config, stores: Partial<Stores> = {}, now: () => number = Date.now, services: Partial<Services> = {}) {
  const store = stores.rooms ?? memoryStore;
  const stats = stores.stats ?? memoryStats();
  const feedback = stores.feedback ?? memoryFeedback();
  const photos = services.photos ?? cloudinaryPhotos(config.cloudinary);
  const google = services.google !== undefined ? services.google : await googleVerifier(config.googleClientIds);
  const auth = new Auth(stores.users ?? memoryUsers(), config.jwtSecret, config.adminEmails, now, google, (u) => photos.allowed(u));
  const rooms = new RoomManager(config, now, (u) => photos.allowed(u));
  for (const room of await store.load()) rooms.restore(room);

  // Online games are counted by the server itself (clients only report offline plays).
  rooms.onPlay = ({ playId, room, gameId, players, at }) => {
    stats
      .addPlays([{ id: playId, deviceId: `room:${room.code}`, gameId, group: room.group, mode: 'online', players, at }])
      .catch((e) => console.error('play save failed', e));
    recsCache.clear();
  };

  const app = express();
  app.set('trust proxy', 1); // Render/Vercel sit in front: rate limits use the real client IP
  app.use(cors({ origin: config.corsOrigins }));
  // Photo uploads carry a resized image (~50 kB); everything else is small.
  app.use('/uploads', express.json({ limit: '600kb' }));
  app.use(express.json({ limit: '64kb' }));

  const authLimit = new RateLimiter(10, 60_000, now);
  const statsLimit = new RateLimiter(30, 60_000, now);
  const uploadLimit = new RateLimiter(8, 10 * 60_000, now);
  const feedbackLimit = new RateLimiter(5, 10 * 60_000, now);

  // `features` tells the apps whether to offer photo upload and Google sign-in.
  app.get('/health', (_req, res) =>
    res.json({ ok: true, rooms: rooms.rooms.size, features: { photos: photos.enabled, google: auth.googleEnabled } }),
  );

  // Lets the join screen say "no such room" before asking for a name.
  app.get('/rooms/public', (req, res) => {
    const group = req.query.group;
    if (group !== undefined && !isGroup(group)) return res.status(400).json({ error: 'bad_group' });
    res.json({ rooms: rooms.listPublic(group) });
  });
  app.get('/rooms/:code', (req, res) => {
    const room = rooms.get(normalizeCode(req.params.code));
    if (!room) return res.status(404).json({ exists: false });
    res.json({ exists: true, group: room.group, players: room.players.length, mode: room.mode, gameId: room.gameId, isPublic: room.isPublic });
  });

  // ── Accounts ─────────────────────────────────────────────────────────────
  const limited = (limiter: RateLimiter) => (req: Request, res: Response, next: NextFunction) =>
    limiter.allow(req.ip ?? 'unknown') ? next() : res.status(429).json({ ok: false, error: 'rate_limited' });

  app.post('/auth/register', limited(authLimit), async (req, res) => {
    const r = await auth.register(req.body ?? {});
    res.status(r.ok ? 201 : r.error === 'email_taken' ? 409 : 400).json(r);
  });
  app.post('/auth/login', limited(authLimit), async (req, res) => {
    const r = await auth.login(req.body ?? {});
    res.status(r.ok ? 200 : 401).json(r);
  });
  app.post('/auth/google', limited(authLimit), async (req, res) => {
    const r = await auth.googleSignIn(req.body?.idToken);
    res.status(r.ok ? (r.created ? 201 : 200) : r.error === 'google_unavailable' ? 503 : 401).json(r);
  });
  /** Signed-in user, or null (no error) for endpoints that work either way. */
  const optionalUser = (req: Request) => auth.verify(bearer(req.headers.authorization));
  const signedIn = async (req: Request, res: Response, next: NextFunction) => {
    const user = await auth.verify(bearer(req.headers.authorization));
    if (!user) return res.status(401).json({ ok: false, error: 'unauthorized' });
    res.locals.user = user;
    next();
  };
  const adminOnly = (_req: Request, res: Response, next: NextFunction) =>
    (res.locals.user as PublicUser).role === 'admin' ? next() : res.status(403).json({ ok: false, error: 'forbidden' });
  app.get('/auth/me', signedIn, (_req, res) => res.json({ ok: true, user: res.locals.user }));
  // Display name and profile picture.
  app.patch('/auth/me', limited(authLimit), signedIn, async (req, res) => {
    const r = await auth.updateProfile((res.locals.user as PublicUser).id, req.body ?? {});
    if (!r.ok) return res.status(400).json(r);
    if (r.previousAvatar && r.previousAvatar !== r.user.avatar) void photos.remove(r.previousAvatar);
    res.json({ ok: true, user: r.user });
  });
  // Account deletion, from the apps and from the website's /account page.
  app.post('/auth/delete', limited(authLimit), signedIn, async (req, res) => {
    const user = res.locals.user as PublicUser;
    const r = await auth.deleteAccount(user.id, { password: req.body?.password, googleIdToken: req.body?.googleIdToken });
    if (!r.ok) return res.status(401).json(r);
    void photos.remove(r.avatar); // a Google picture or older photo outside the user folder: no-op
    void photos.removeUser(user.id);
    await feedback.forgetUser(user.id).catch((e) => console.error('feedback unlink failed', e));
    res.json({ ok: true });
  });

  // ── Photos ───────────────────────────────────────────────────────────────
  // Guests may upload too (their photo is deleted after GUEST_PHOTO_DAYS).
  app.post('/uploads/avatar', limited(uploadLimit), async (req, res) => {
    const user = await optionalUser(req);
    const r = await photos.upload(req.body?.image, { userId: user?.id ?? null });
    res.status(r.ok ? 201 : r.error === 'photos_unavailable' ? 503 : 400).json(r);
  });

  // ── Feedback ─────────────────────────────────────────────────────────────
  app.post('/feedback', limited(feedbackLimit), async (req, res) => {
    const f = parseFeedback(req.body ?? {});
    if (!f.ok) return res.status(400).json(f);
    const user = await optionalUser(req);
    const { ok: _ok, ...fields } = f;
    await feedback.add({ id: randomUUID(), ...fields, userId: user?.id ?? null, userEmail: user?.email ?? null, at: now() });
    res.status(201).json({ ok: true });
  });

  // ── Plays, likes, recommendations ────────────────────────────────────────
  // Offline plays (one-phone games, Local Play) and every 👍/👎 arrive here in
  // batches; the apps queue them while offline.
  app.post('/stats/events', limited(statsLimit), async (req, res) => {
    const { deviceId, events } = req.body ?? {};
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(deviceId) || !Array.isArray(events) || events.length > 100) {
      return res.status(400).json({ ok: false, error: 'bad_request' });
    }
    const t = now();
    const plays: PlayRecord[] = [];
    let accepted = 0;
    for (const e of events) {
      if (!e || typeof e !== 'object' || !gameIds.has(e.gameId) || !isGroup(e.group)) continue;
      const at = typeof e.at === 'number' && e.at > t - 30 * DAY && e.at < t + DAY ? e.at : null;
      if (at === null || typeof e.id !== 'string' || e.id.length > 64) continue;
      if (e.type === 'play') {
        // Online plays are recorded by the server; a client can't add more.
        if (!PLAY_MODES.includes(e.mode) || e.mode === 'online') continue;
        const players = Number.isInteger(e.players) ? Math.min(100, Math.max(1, e.players)) : 1;
        plays.push({ id: `${deviceId}:${e.id}`, deviceId, gameId: e.gameId, group: e.group, mode: e.mode, players, at });
        accepted++;
      } else if (e.type === 'rate' && (e.vote === 1 || e.vote === -1) && typeof e.playId === 'string' && e.playId.length <= 100) {
        await stats.rate({ deviceId, playId: e.playId, gameId: e.gameId, group: e.group, vote: e.vote, at });
        accepted++;
      }
    }
    await stats.addPlays(plays);
    if (accepted) recsCache.clear();
    res.json({ ok: true, accepted });
  });

  const recsCache = new Map<string, { at: number; body: unknown }>();
  app.get('/stats/recommendations', async (req, res) => {
    const group = req.query.group;
    if (!isGroup(group)) return res.status(400).json({ ok: false, error: 'bad_group' });
    const cached = recsCache.get(group);
    if (cached && now() - cached.at < RECS_TTL) return res.json(cached.body);
    const t = now();
    const summary = await stats.summary(t - 90 * DAY);
    const body = { ok: true, group, updatedAt: t, games: recommend(summary, bundle.games, group, t) };
    recsCache.set(group, { at: t, body });
    res.set('Cache-Control', 'public, max-age=300').json(body);
  });

  // ── Admin ────────────────────────────────────────────────────────────────
  app.get('/admin/stats', signedIn, adminOnly, async (req, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 30));
    const t = now();
    const summary = await stats.summary(t - days * DAY);
    res.json({ ok: true, ...adminReport(summary, bundle.games, days, t), publicRooms: rooms.listPublic().length, liveRooms: rooms.rooms.size });
  });
  app.get('/admin/reports', signedIn, adminOnly, async (_req, res) => {
    res.json({ ok: true, reports: await stats.reports(100) });
  });
  app.get('/admin/feedback', signedIn, adminOnly, async (req, res) => {
    const kind = FEEDBACK_KINDS.includes(req.query.kind as FeedbackKind) ? (req.query.kind as FeedbackKind) : undefined;
    res.json({ ok: true, feedback: await feedback.list(200, kind) });
  });

  const httpServer = createServer(app);
  // Short heartbeat: a phone that drops off the network is noticed in ~18s (default ~45s),
  // so its seat frees up quickly for the same player coming back.
  const io = new Server(httpServer, { cors: { origin: config.corsOrigins }, maxHttpBufferSize: 64_000, pingInterval: 10_000, pingTimeout: 8_000 });
  const { broadcast, stopBots } = wireSockets(io, rooms, store, { auth, stats }, config.botDelayMs);

  const sweeper = setInterval(() => {
    const { changed, removed } = rooms.sweep();
    changed.forEach(broadcast);
    removed.forEach((r) => store.remove(r.code));
  }, 5_000);
  // Old guest photos: shortly after boot, then daily.
  const photoSweep = () =>
    photos
      .sweepGuests(now())
      .then((n) => n && console.log(`deleted ${n} old guest photos`))
      .catch((e) => console.error('photo sweep failed', e));
  const photoTimers = photos.enabled ? [setTimeout(photoSweep, 60_000), setInterval(photoSweep, 86_400_000)] : [];

  return {
    rooms,
    io,
    httpServer,
    auth,
    stats,
    feedback,
    listen: (port: number) => new Promise<number>((resolve) => httpServer.listen(port, () => resolve((httpServer.address() as { port: number }).port))),
    close: async () => {
      clearInterval(sweeper);
      stopBots();
      photoTimers.forEach((t) => clearTimeout(t));
      io.close();
      await store.close();
    },
  };
}
