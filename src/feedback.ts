// Player feedback from the apps and website: how it went, games they'd like,
// and bug reports. Read by admins on the /admin page.
import mongoose from 'mongoose';

export const FEEDBACK_KINDS = ['experience', 'idea', 'bug'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_PLATFORMS = ['web', 'android', 'ios', 'other'] as const;
export type FeedbackPlatform = (typeof FEEDBACK_PLATFORMS)[number];

export interface FeedbackRecord {
  id: string;
  kind: FeedbackKind;
  message: string;
  /** 1–5 stars, experience feedback only. */
  rating: number | null;
  /** Optional email so we can reply. */
  contact: string | null;
  platform: FeedbackPlatform;
  appVersion: string | null;
  /** Browser or phone model/OS, to help reproduce bugs. */
  device: string | null;
  /** Signed-in account, if any. */
  userId: string | null;
  userEmail: string | null;
  at: number;
}

export interface FeedbackStore {
  add(f: FeedbackRecord): Promise<void>;
  list(limit: number, kind?: FeedbackKind): Promise<FeedbackRecord[]>;
  /** Removes a deleted account's link to its feedback (the text stays, anonymous). */
  forgetUser(userId: string): Promise<void>;
}

export function memoryFeedback(): FeedbackStore {
  let items: FeedbackRecord[] = [];
  return {
    async add(f) {
      items.unshift(f);
      items.length = Math.min(items.length, 1000);
    },
    async list(limit, kind) {
      return items.filter((f) => !kind || f.kind === kind).slice(0, limit);
    },
    async forgetUser(userId) {
      items = items.map((f) => (f.userId === userId ? { ...f, userId: null, userEmail: null, contact: null } : f));
    },
  };
}

const Feedback = mongoose.model(
  'Feedback',
  new mongoose.Schema({
    _id: String,
    kind: { type: String, index: true },
    message: String,
    rating: { type: Number, default: null },
    contact: { type: String, default: null },
    platform: String,
    appVersion: { type: String, default: null },
    device: { type: String, default: null },
    userId: { type: String, default: null, index: true },
    userEmail: { type: String, default: null },
    at: { type: Date, index: true },
  }),
);

/** Requires an open mongoose connection (see mongoStore). */
export function mongoFeedback(): FeedbackStore {
  return {
    async add(f) {
      await Feedback.create({ ...f, _id: f.id, at: new Date(f.at) });
    },
    async list(limit, kind) {
      const docs = await Feedback.find(kind ? { kind } : {}).sort({ at: -1 }).limit(limit).lean();
      return docs.map(({ _id, __v, ...d }) => ({ ...(d as unknown as FeedbackRecord), id: _id as string, at: new Date(d.at as Date).getTime() }));
    },
    async forgetUser(userId) {
      await Feedback.updateMany({ userId }, { $set: { userId: null, userEmail: null, contact: null } });
    },
  };
}

/** Validates a submission; returns the cleaned fields or an error. */
export function parseFeedback(body: Record<string, unknown>) {
  const kind = body.kind as FeedbackKind;
  if (!FEEDBACK_KINDS.includes(kind)) return { ok: false as const, error: 'bad_kind' };
  const message = typeof body.message === 'string' ? body.message.replace(/\r\n/g, '\n').trim() : '';
  if (message.length < 3 || message.length > 2000) return { ok: false as const, error: 'bad_message' };
  const rating = kind === 'experience' && Number.isInteger(body.rating) && (body.rating as number) >= 1 && (body.rating as number) <= 5 ? (body.rating as number) : null;
  let contact: string | null = null;
  if (typeof body.contact === 'string' && body.contact.trim()) {
    const c = body.contact.trim().toLowerCase();
    if (c.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return { ok: false as const, error: 'bad_contact' };
    contact = c;
  }
  const platform = (FEEDBACK_PLATFORMS as readonly string[]).includes(body.platform as string) ? (body.platform as FeedbackPlatform) : 'other';
  const appVersion = typeof body.appVersion === 'string' && /^[\w.+-]{1,30}$/.test(body.appVersion) ? body.appVersion : null;
  const device = typeof body.device === 'string' && body.device.trim() ? body.device.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) : null;
  return { ok: true as const, kind, message, rating, contact, platform, appVersion, device };
}
