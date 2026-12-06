// Avatars and photos, Google sign-in, and player feedback.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { GoogleProfile } from '../src/auth';
import { loadConfig } from '../src/config';
import { checkCloudinaryUrl, cloudinaryPhotos, decodeImage, parseCloudinaryUrl } from '../src/photos';
import { RoomManager } from '../src/rooms';
import { AVATARS, avatarPreset, defaultAvatar } from '../src/shared/engine';

const CLOUD = cloudinaryPhotos({ cloudName: 'zipdemo', apiKey: 'k', apiSecret: 's' });
const PHOTO = 'https://res.cloudinary.com/zipdemo/image/upload/f_auto,q_auto/v1712345678/zipplay/guests/abc-123.jpg';
const GOOGLE_PHOTO = 'https://lh3.googleusercontent.com/a/ACg8ocJxyz123=s96-c';
// Smallest valid-looking JPEG for upload checks: magic bytes + padding.
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]).toString('base64')}`;

describe('avatars', () => {
  it('has unique preset ids and a stable default per seed', () => {
    expect(new Set(AVATARS.map((a) => a.id)).size).toBe(AVATARS.length);
    expect(defaultAvatar('abc')).toBe(defaultAvatar('abc'));
    expect(avatarPreset(defaultAvatar('player-1'))).not.toBeNull();
    expect(avatarPreset('a:nope')).toBeNull();
    expect(avatarPreset(PHOTO)).toBeNull();
  });

  const cfg = { maxPlayers: 10, hostGraceMs: 1000, idleRoomMs: 10_000, maxPublicPlayers: 10 };

  it('keeps presets and our photos in private rooms, and falls back for anything else', () => {
    const rooms = new RoomManager(cfg, Date.now, (u) => CLOUD.allowed(u));
    const r = rooms.create({ name: 'Ada', avatar: PHOTO, group: 'friends', tier: 'regular' });
    if (!r.ok) throw new Error(r.error);
    expect(r.player.avatar).toBe(PHOTO);
    const fox = rooms.join(r.room.code, 'Bayo', 'a:fox');
    const bad = rooms.join(r.room.code, 'Chi', 'https://evil.example.com/x.jpg');
    const none = rooms.join(r.room.code, 'Dayo');
    if (!fox.ok || !bad.ok || !none.ok) throw new Error('join failed');
    expect(fox.player.avatar).toBe('a:fox');
    expect(bad.player.avatar).toBe(defaultAvatar(bad.player.id));
    expect(none.player.avatar).toBe(defaultAvatar(none.player.id));
    const view = rooms.viewFor(r.room, r.player.id);
    expect(view.me.avatar).toBe(PHOTO);
    expect(view.players.map((p) => p.avatar)).toEqual([PHOTO, 'a:fox', bad.player.avatar, none.player.avatar]);
  });

  it('never shows photos in public rooms', () => {
    const rooms = new RoomManager(cfg, Date.now, (u) => CLOUD.allowed(u));
    const r = rooms.create({ name: 'Ada', avatar: GOOGLE_PHOTO, group: 'friends', tier: 'clean', isPublic: true, hostUserId: 'u1' });
    if (!r.ok) throw new Error(r.error);
    expect(r.player.avatar).toBe(defaultAvatar(r.player.id));
    const j = rooms.join(r.room.code, 'Bayo', PHOTO);
    if (!j.ok) throw new Error(j.error);
    expect(avatarPreset(j.player.avatar)).not.toBeNull();
    // A preset survives, and the lobby list shows the host's preset.
    const k = rooms.join(r.room.code, 'Chi', 'a:owl');
    expect(k.ok && k.player.avatar).toBe('a:owl');
  });

  it('updates the avatar when someone takes their seat back from a new device', () => {
    const rooms = new RoomManager(cfg);
    const r = rooms.create({ name: 'Ada', group: 'friends', tier: 'regular' });
    if (!r.ok) throw new Error(r.error);
    const j = rooms.join(r.room.code, 'Bayo', 'a:cat');
    if (!j.ok) throw new Error(j.error);
    const again = rooms.join(r.room.code, 'bayo', 'a:dog');
    expect(again.ok && again.player.id).toBe(j.player.id);
    expect(j.player.avatar).toBe('a:dog');
  });
});

describe('photos', () => {
  it('reads CLOUDINARY_URL', () => {
    expect(parseCloudinaryUrl('cloudinary://123:abc-DEF@my-cloud')).toEqual({ apiKey: '123', apiSecret: 'abc-DEF', cloudName: 'my-cloud' });
    expect(parseCloudinaryUrl('nonsense')).toBeNull();
    // What people actually paste from the dashboard.
    expect(parseCloudinaryUrl('CLOUDINARY_URL=cloudinary://123:abc@my-cloud')?.cloudName).toBe('my-cloud');
    expect(parseCloudinaryUrl(' "cloudinary://123:abc@my-cloud" ')?.apiSecret).toBe('abc');
    expect(checkCloudinaryUrl('cloudinary://123:<your_api_secret>@my-cloud').problem).toContain('placeholder');
    expect(checkCloudinaryUrl('cloudinary://123@my-cloud').problem).toContain('must look like');
    expect(parseCloudinaryUrl(undefined)).toBeNull();
  });

  it('only accepts small real images', () => {
    expect(decodeImage(JPEG)).not.toBeNull();
    expect(decodeImage('data:image/jpeg;base64,' + Buffer.alloc(200, 1).toString('base64'))).toBeNull(); // not a JPEG
    expect(decodeImage('data:image/gif;base64,R0lGODlh')).toBeNull();
    expect(decodeImage(`data:image/png;base64,${Buffer.alloc(500_000).toString('base64')}`)).toBeNull();
    expect(decodeImage(42)).toBeNull();
  });

  it('accepts only our Cloudinary folder and Google profile pictures', () => {
    expect(CLOUD.allowed(PHOTO)).toBe(true);
    expect(CLOUD.allowed(GOOGLE_PHOTO)).toBe(true);
    expect(CLOUD.allowed('https://res.cloudinary.com/someoneelse/image/upload/v1/x.jpg')).toBe(false);
    expect(CLOUD.allowed('https://res.cloudinary.com/zipdemo/image/upload/v1/x.jpg?<script>')).toBe(false);
    expect(CLOUD.allowed('a:fox')).toBe(false);
  });

  it('signs uploads and deletes the way Cloudinary expects', async () => {
    const calls: { url: string; form: URLSearchParams }[] = [];
    const fakeFetch = (async (url: string, init: { body: URLSearchParams }) => {
      calls.push({ url, form: init.body });
      return new Response(JSON.stringify({ secure_url: 'https://res.cloudinary.com/zipdemo/image/upload/v17/zipplay/guests/x.jpg' }), { status: 200 });
    }) as unknown as typeof fetch;
    const photos = cloudinaryPhotos({ cloudName: 'zipdemo', apiKey: 'key1', apiSecret: 'shh' }, fakeFetch);
    const r = await photos.upload(JPEG, { userId: null });
    expect(r).toEqual({ ok: true, url: 'https://res.cloudinary.com/zipdemo/image/upload/f_auto,q_auto/v17/zipplay/guests/x.jpg' });
    const { url, form } = calls[0];
    expect(url).toBe('https://api.cloudinary.com/v1_1/zipdemo/image/upload');
    expect(form.get('api_key')).toBe('key1');
    expect(form.get('tags')).toBe('zipplay_guest');
    expect(form.get('folder')).toBe('Zipplay/profile-pictures');
    expect(form.get('public_id')).toMatch(/^g-[0-9a-f-]{36}$/);
    const signed = ['folder', 'public_id', 'tags', 'timestamp', 'transformation'].map((k) => `${k}=${form.get(k)}`).join('&');
    expect(form.get('signature')).toBe(createHash('sha1').update(signed + 'shh').digest('hex'));

    await photos.upload(JPEG, { userId: 'u1' });
    const account = calls.splice(1, 1)[0].form;
    expect(account.get('tags')).toBe('zipplay_user,zipplay_user_u1'); // per-user tag: deleted with the account
    expect(account.get('public_id')).toMatch(/^u-u1-[0-9a-f]{8}$/);
    await photos.remove('https://res.cloudinary.com/zipdemo/image/upload/f_auto,q_auto/v17/Zipplay/profile-pictures/u-u1-ab12.jpg');
    expect(calls[1].url).toBe('https://api.cloudinary.com/v1_1/zipdemo/image/destroy');
    expect(calls[1].form.get('public_id')).toBe('Zipplay/profile-pictures/u-u1-ab12');
    await photos.remove(GOOGLE_PHOTO); // not ours: nothing to delete
    expect(calls).toHaveLength(2);
    await photos.removeUser('u1-abc');
    expect(calls[2].url).toBe('https://api.cloudinary.com/v1_1/zipdemo/resources/image/tags/zipplay_user_u1-abc');
  });
});

// ── Over HTTP, with Google and Cloudinary faked ─────────────────────────────

const tokens = new Map<string, GoogleProfile>();
// The app's clock jumps a minute per request so the sign-in rate limit never trips.
let clock = Date.now();
const nowSec = () => Math.floor(clock / 1000);
const uploads: string[] = [];
const removed: string[] = [];
const app = await createApp(
  { ...loadConfig({}), corsOrigins: ['*'], adminEmails: ['boss@example.com'] },
  {},
  () => clock,
  {
    google: async (t) => tokens.get(t) ?? null,
    photos: {
      enabled: true,
      allowed: (u): u is string => CLOUD.allowed(u),
      upload: async (image, owner) => {
        if (!decodeImage(image)) return { ok: false, error: 'bad_image' };
        uploads.push(owner.userId ?? 'guest');
        return { ok: true, url: PHOTO.replace('abc-123', `${owner.userId ?? 'guest'}-${uploads.length}`) };
      },
      remove: async (u) => void (u && removed.push(u)),
      removeUser: async (id) => void removed.push(`user:${id}`),
      sweepGuests: async () => 0,
    },
  },
);
let url = '';
beforeAll(async () => {
  url = `http://localhost:${await app.listen(0)}`;
});
afterAll(() => app.close());

const http = async (method: string, path: string, body?: unknown, token?: string) => {
  clock += 61_000;
  const res = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

describe('Google sign-in', () => {
  it('says which optional features are on', async () => {
    expect((await http('GET', '/health')).body.features).toEqual({ photos: true, google: true });
  });

  it('creates an account with the Google name and picture, then signs the same person in again', async () => {
    tokens.set('t-new', { sub: 'g-1', email: 'Ngozi@Example.com', emailVerified: true, name: 'Ngozi Okafor-Adebayo-Long', picture: GOOGLE_PHOTO, iat: nowSec() });
    const first = await http('POST', '/auth/google', { idToken: 't-new' });
    expect(first.status).toBe(201);
    expect(first.body.user).toMatchObject({ email: 'ngozi@example.com', name: 'Ngozi Okafor-Adebayo', avatar: GOOGLE_PHOTO, hasPassword: false, google: true });
    const again = await http('POST', '/auth/google', { idToken: 't-new' });
    expect(again.status).toBe(200);
    expect(again.body.user.id).toBe(first.body.user.id);
    // No password to sign in with: the app tells them to use Google.
    expect((await http('POST', '/auth/login', { email: 'ngozi@example.com', password: 'whatever123' })).body.error).toBe('use_google');
  });

  it('links Google to an existing email account', async () => {
    const reg = await http('POST', '/auth/register', { email: 'tunde@example.com', password: 'password123', name: 'Tunde' });
    tokens.set('t-link', { sub: 'g-2', email: 'tunde@example.com', emailVerified: true, name: 'T', picture: null, iat: nowSec() });
    const g = await http('POST', '/auth/google', { idToken: 't-link' });
    expect(g.status).toBe(200);
    expect(g.body.user).toMatchObject({ id: reg.body.user.id, name: 'Tunde', hasPassword: true, google: true });
  });

  it('refuses bad tokens and unverified emails', async () => {
    tokens.set('t-unverified', { sub: 'g-3', email: 'x@example.com', emailVerified: false, name: 'X', picture: null, iat: nowSec() });
    expect((await http('POST', '/auth/google', { idToken: 't-unverified' })).body.error).toBe('bad_google');
    expect((await http('POST', '/auth/google', { idToken: 'forged' })).status).toBe(401);
    expect((await http('POST', '/auth/google', {})).status).toBe(401);
  });

  it('deletes a Google-only account after a fresh Google sign-in, not with a stale or someone else’s', async () => {
    tokens.set('t-del', { sub: 'g-4', email: 'del-g@example.com', emailVerified: true, name: 'Del', picture: null, iat: nowSec() });
    const s = await http('POST', '/auth/google', { idToken: 't-del' });
    const token = s.body.token as string;
    tokens.set('t-old', { sub: 'g-4', email: 'del-g@example.com', emailVerified: true, name: 'Del', picture: null, iat: nowSec() - 3600 });
    tokens.set('t-other', { sub: 'g-1', email: 'ngozi@example.com', emailVerified: true, name: 'N', picture: null, iat: nowSec() });
    expect((await http('POST', '/auth/delete', { googleIdToken: 't-old' }, token)).status).toBe(401);
    expect((await http('POST', '/auth/delete', { googleIdToken: 't-other' }, token)).status).toBe(401);
    expect((await http('POST', '/auth/delete', { password: '' }, token)).status).toBe(401);
    expect((await http('POST', '/auth/delete', { googleIdToken: 't-del' }, token)).status).toBe(200);
    expect((await http('GET', '/auth/me', undefined, token)).status).toBe(401);
  });
});

describe('profile pictures over HTTP', () => {
  it('lets guests and signed-in users upload, and keeps account photos tidy', async () => {
    expect((await http('POST', '/uploads/avatar', { image: 'data:image/gif;base64,R0lGOD' })).status).toBe(400);
    const guest = await http('POST', '/uploads/avatar', { image: JPEG });
    expect(guest.status).toBe(201);
    expect(CLOUD.allowed(guest.body.url)).toBe(true);

    const reg = await http('POST', '/auth/register', { email: 'pic@example.com', password: 'password123', name: 'Pic', avatar: 'a:lion' });
    const token = reg.body.token as string;
    expect(reg.body.user.avatar).toBe('a:lion');
    const up = await http('POST', '/uploads/avatar', { image: JPEG }, token);
    expect(up.body.url).toContain(reg.body.user.id);

    const set = await http('PATCH', '/auth/me', { avatar: up.body.url }, token);
    expect(set.body.user.avatar).toBe(up.body.url);
    expect((await http('PATCH', '/auth/me', { avatar: 'https://evil.example.com/a.jpg' }, token)).body.error).toBe('bad_avatar');
    expect((await http('PATCH', '/auth/me', { name: '' }, token)).body.error).toBe('bad_name');
    // Replacing the photo deletes the old one; so does deleting the account.
    const next = await http('PATCH', '/auth/me', { avatar: 'a:owl', name: 'Pic Two' }, token);
    expect(next.body.user).toMatchObject({ avatar: 'a:owl', name: 'Pic Two' });
    expect(removed).toContain(up.body.url);
    await http('PATCH', '/auth/me', { avatar: up.body.url }, token);
    await http('POST', '/auth/delete', { password: 'password123' }, token);
    expect(removed.filter((u) => u === up.body.url)).toHaveLength(2);
    expect(removed).toContain(`user:${reg.body.user.id}`);
  });
});

describe('feedback', () => {
  it('takes experience, ideas and bugs, and only admins can read them', async () => {
    expect((await http('POST', '/feedback', { kind: 'rant', message: 'hello' })).body.error).toBe('bad_kind');
    expect((await http('POST', '/feedback', { kind: 'bug', message: 'x' })).body.error).toBe('bad_message');
    expect((await http('POST', '/feedback', { kind: 'bug', message: 'Timer froze', contact: 'not-an-email' })).body.error).toBe('bad_contact');

    expect((await http('POST', '/feedback', { kind: 'experience', message: 'Loved Imposter!', rating: 5, platform: 'android', appVersion: '1.0.2+3', device: 'Android 14 (Pixel 7)' })).status).toBe(201);
    const reg = await http('POST', '/auth/register', { email: 'fan@example.com', password: 'password123', name: 'Fan' });
    expect((await http('POST', '/feedback', { kind: 'idea', message: 'Add Ludo please', rating: 4, contact: 'Fan@Example.com' }, reg.body.token)).status).toBe(201);

    expect((await http('GET', '/admin/feedback', undefined, reg.body.token)).status).toBe(403);
    const boss = await http('POST', '/auth/register', { email: 'boss@example.com', password: 'password123', name: 'Boss' });
    const all = await http('GET', '/admin/feedback', undefined, boss.body.token);
    expect(all.body.feedback).toHaveLength(2);
    expect(all.body.feedback[0]).toMatchObject({ kind: 'idea', message: 'Add Ludo please', rating: null, contact: 'fan@example.com', userEmail: 'fan@example.com', platform: 'other' });
    expect(all.body.feedback[1]).toMatchObject({ kind: 'experience', rating: 5, platform: 'android', appVersion: '1.0.2+3', device: 'Android 14 (Pixel 7)', userId: null });
    expect((await http('GET', '/admin/feedback?kind=bug', undefined, boss.body.token)).body.feedback).toHaveLength(0);

    // Deleting the account unlinks it from the feedback it sent.
    await http('POST', '/auth/delete', { password: 'password123' }, reg.body.token);
    const after = await http('GET', '/admin/feedback?kind=idea', undefined, boss.body.token);
    expect(after.body.feedback[0]).toMatchObject({ message: 'Add Ludo please', userId: null, userEmail: null, contact: null });
  });
});
