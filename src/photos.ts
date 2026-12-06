// Profile photos, stored on Cloudinary. The apps resize to ~256px and send a
// small data URL; the server signs the upload so the API secret stays here.
// Guest photos are deleted after GUEST_PHOTO_DAYS; account photos when the
// account is deleted or the photo is replaced.
import { createHash, randomUUID } from 'node:crypto';

export const GUEST_PHOTO_DAYS = 30;
/** Media Library folder for every profile photo (folder names are case-sensitive). */
export const PHOTO_FOLDER = 'Zipplay/profile-pictures';
/** Every photo an account uploads carries this tag, so they can all be deleted together. */
const userTag = (userId: string) => `zipplay_user_${userId}`;
const MAX_BYTES = 400_000;

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

/**
 * CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@<cloud_name> (copied from the Cloudinary dashboard).
 * Forgiving about what people paste: a leading "CLOUDINARY_URL=", quotes, spaces.
 */
export function parseCloudinaryUrl(url: string | undefined): CloudinaryConfig | null {
  return checkCloudinaryUrl(url).config;
}

/** The parsed config, or why it can't be used (logged at startup; never includes the secret). */
export function checkCloudinaryUrl(url: string | undefined): { config: CloudinaryConfig | null; problem: string | null } {
  if (!url?.trim()) return { config: null, problem: null };
  const v = url.trim().replace(/^CLOUDINARY_URL\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim();
  const m = v.match(/^cloudinary:\/\/([^:\s]+):([^@\s]+)@([A-Za-z0-9_-]+)\/?$/);
  if (!m) return { config: null, problem: 'CLOUDINARY_URL must look like cloudinary://API_KEY:API_SECRET@CLOUD_NAME' };
  if (/[<>]/.test(m[2])) return { config: null, problem: 'CLOUDINARY_URL still has the <your_api_secret> placeholder: put the real API secret in' };
  return { config: { apiKey: m[1], apiSecret: m[2], cloudName: m[3] }, problem: null };
}

export interface PhotoStore {
  readonly enabled: boolean;
  /** Is this a photo URL we accept as an avatar? */
  allowed(url: unknown): url is string;
  upload(image: unknown, owner: { userId: string | null }): Promise<{ ok: true; url: string } | { ok: false; error: 'bad_image' | 'photos_unavailable' }>;
  /** Delete a photo we uploaded (no-op for anything else). */
  remove(url: string | null | undefined): Promise<void>;
  /** Delete every photo an account uploaded (account deletion). */
  removeUser(userId: string): Promise<void>;
  /** Delete guest photos older than GUEST_PHOTO_DAYS. */
  sweepGuests(now: number): Promise<number>;
}

const GOOGLE_PHOTO = /^https:\/\/lh\d\.googleusercontent\.com\/[A-Za-z0-9_\-=/.]{10,400}$/;

/** Decodes a data URL and checks it really is a small JPEG, PNG or WebP. */
export function decodeImage(image: unknown): Buffer | null {
  if (typeof image !== 'string' || image.length > MAX_BYTES * 1.4) return null;
  const m = image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100 || buf.length > MAX_BYTES) return null;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const webp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  return jpeg || png || webp ? buf : null;
}

export function cloudinaryPhotos(cfg: CloudinaryConfig | null, fetchFn: typeof fetch = fetch): PhotoStore {
  const ours = cfg
    ? new RegExp(`^https://res\\.cloudinary\\.com/${cfg.cloudName}/image/upload/[A-Za-z0-9_,/.\\-]{10,300}$`)
    : null;
  const api = cfg ? `https://api.cloudinary.com/v1_1/${cfg.cloudName}` : '';

  const sign = (params: Record<string, string>) => {
    const base = Object.keys(params)
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&');
    return createHash('sha1').update(base + cfg!.apiSecret).digest('hex');
  };
  const signedForm = (params: Record<string, string>) => {
    const form = new URLSearchParams({ ...params, api_key: cfg!.apiKey, signature: sign(params) });
    return form;
  };
  const adminAuth = () => `Basic ${Buffer.from(`${cfg!.apiKey}:${cfg!.apiSecret}`).toString('base64')}`;

  /** public_id from one of our delivery URLs: …/upload/<transforms>/v123/<public_id>.<ext> */
  const publicIdOf = (url: string) => url.match(/\/upload\/(?:[^/]+\/)*?v\d+\/(.+)\.[a-z]+$/)?.[1] ?? null;

  return {
    enabled: !!cfg,
    allowed(url): url is string {
      return typeof url === 'string' && ((ours?.test(url) ?? false) || GOOGLE_PHOTO.test(url));
    },
    async upload(image, owner) {
      if (!cfg) return { ok: false, error: 'photos_unavailable' };
      const buf = decodeImage(image);
      if (!buf) return { ok: false, error: 'bad_image' };
      const params: Record<string, string> = {
        // All in one folder; the name says whose it is (u-<account id>-… or g-…).
        folder: PHOTO_FOLDER,
        public_id: owner.userId ? `u-${owner.userId}-${randomUUID().slice(0, 8)}` : `g-${randomUUID()}`,
        // Deletion goes by tag, which works whatever folder mode the Cloudinary account uses.
        tags: owner.userId ? `zipplay_user,${userTag(owner.userId)}` : 'zipplay_guest',
        // Stored already cropped to a face-centred square, so a huge original never sits on the CDN.
        transformation: 'c_fill,g_face,w_256,h_256',
        timestamp: String(Math.floor(Date.now() / 1000)),
      };
      const form = signedForm(params);
      form.set('file', image as string);
      const res = await fetchFn(`${api}/image/upload`, { method: 'POST', body: form });
      const body = (await res.json().catch(() => ({}))) as { secure_url?: string; error?: { message?: string } };
      if (!res.ok || !body.secure_url) {
        console.error('cloudinary upload failed', res.status, body.error?.message);
        return { ok: false, error: res.status >= 500 ? 'photos_unavailable' : 'bad_image' };
      }
      // f_auto,q_auto: each phone gets the smallest format it supports.
      return { ok: true, url: body.secure_url.replace('/image/upload/', '/image/upload/f_auto,q_auto/') };
    },
    async remove(url) {
      if (!cfg || !url || !ours!.test(url)) return;
      const publicId = publicIdOf(url);
      if (!publicId) return;
      const params = { public_id: publicId, timestamp: String(Math.floor(Date.now() / 1000)) };
      await fetchFn(`${api}/image/destroy`, { method: 'POST', body: signedForm(params) }).catch((e) => console.error('photo delete failed', e));
    },
    async removeUser(userId) {
      if (!cfg || !/^[A-Za-z0-9-]+$/.test(userId)) return;
      const res = await fetchFn(`${api}/resources/image/tags/${userTag(userId)}`, { method: 'DELETE', headers: { Authorization: adminAuth() } }).catch((e) => {
        console.error('photo delete failed', e);
        return null;
      });
      if (res && !res.ok) console.error('photo delete failed', res.status);
    },
    async sweepGuests(now) {
      if (!cfg) return 0;
      const cutoff = now - GUEST_PHOTO_DAYS * 86_400_000;
      const old: string[] = [];
      let cursor = '';
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ max_results: '500', ...(cursor ? { next_cursor: cursor } : {}) });
        const res = await fetchFn(`${api}/resources/image/tags/zipplay_guest?${q}`, { headers: { Authorization: adminAuth() } });
        if (!res.ok) break;
        const body = (await res.json()) as { resources?: { public_id: string; created_at: string }[]; next_cursor?: string };
        for (const r of body.resources ?? []) if (Date.parse(r.created_at) < cutoff) old.push(r.public_id);
        if (!body.next_cursor) break;
        cursor = body.next_cursor;
      }
      for (let i = 0; i < old.length; i += 100) {
        const q = new URLSearchParams();
        for (const id of old.slice(i, i + 100)) q.append('public_ids[]', id);
        await fetchFn(`${api}/resources/image/upload?${q}`, { method: 'DELETE', headers: { Authorization: adminAuth() } });
      }
      return old.length;
    },
  };
}
