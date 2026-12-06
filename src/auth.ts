// Host accounts (needed to open a public room) and admin access.
// Email + password (bcrypt) or Google sign-in; JWTs. Admins are listed in ADMIN_EMAILS.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { cleanName } from './names';
import { avatarPreset } from './shared/engine/avatars';

export interface User {
  id: string;
  email: string;
  name: string;
  /** null for accounts made with Google only. */
  passwordHash: string | null;
  googleId: string | null;
  /** Profile picture: preset 'a:<id>' or photo URL. */
  avatar: string | null;
  createdAt: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'host' | 'admin';
  avatar: string | null;
  hasPassword: boolean;
  google: boolean;
}

/** What a verified Google ID token tells us. */
export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  /** Seconds since epoch the token was issued. */
  iat: number;
}
export type GoogleVerifier = (idToken: string) => Promise<GoogleProfile | null>;

export interface UserStore {
  byEmail(email: string): Promise<User | null>;
  byId(id: string): Promise<User | null>;
  byGoogleId(googleId: string): Promise<User | null>;
  create(u: User): Promise<void>;
  update(id: string, patch: Partial<Pick<User, 'name' | 'avatar' | 'googleId'>>): Promise<void>;
  remove(id: string): Promise<void>;
}

export function memoryUsers(): UserStore {
  const users = new Map<string, User>();
  return {
    async byEmail(email) {
      return [...users.values()].find((u) => u.email === email) ?? null;
    },
    async byId(id) {
      return users.get(id) ?? null;
    },
    async byGoogleId(googleId) {
      return [...users.values()].find((u) => u.googleId === googleId) ?? null;
    },
    async create(u) {
      users.set(u.id, u);
    },
    async update(id, patch) {
      const u = users.get(id);
      if (u) users.set(id, { ...u, ...patch });
    },
    async remove(id) {
      users.delete(id);
    },
  };
}

const UserModel = mongoose.model(
  'User',
  new mongoose.Schema({
    _id: String,
    email: { type: String, unique: true },
    name: String,
    passwordHash: { type: String, default: null },
    googleId: { type: String, default: null, index: { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } } },
    avatar: { type: String, default: null },
    createdAt: Date,
  }),
);

export function mongoUsers(): UserStore {
  const toUser = (d: Record<string, unknown> | null): User | null =>
    d
      ? {
          id: d._id as string, email: d.email as string, name: d.name as string,
          passwordHash: (d.passwordHash as string | undefined) ?? null, googleId: (d.googleId as string | undefined) ?? null,
          avatar: (d.avatar as string | undefined) ?? null, createdAt: new Date(d.createdAt as Date).getTime(),
        }
      : null;
  return {
    async byEmail(email) {
      return toUser(await UserModel.findOne({ email }).lean());
    },
    async byId(id) {
      return toUser(await UserModel.findById(id).lean());
    },
    async byGoogleId(googleId) {
      return toUser(await UserModel.findOne({ googleId }).lean());
    },
    async create(u) {
      await UserModel.create({
        _id: u.id, email: u.email, name: u.name, passwordHash: u.passwordHash, googleId: u.googleId, avatar: u.avatar, createdAt: new Date(u.createdAt),
      });
    },
    async update(id, patch) {
      await UserModel.updateOne({ _id: id }, { $set: patch });
    },
    async remove(id) {
      await UserModel.deleteOne({ _id: id });
    },
  };
}

export type AuthError =
  | 'bad_email' | 'bad_password' | 'bad_name' | 'email_taken' | 'bad_credentials' | 'unauthorized'
  | 'use_google' | 'bad_google' | 'google_unavailable' | 'bad_avatar';

/** Google ID tokens must be this fresh to confirm deleting an account. */
const REAUTH_SECONDS = 10 * 60;

export class Auth {
  constructor(
    private users: UserStore,
    private secret: string,
    private adminEmails: string[],
    private now: () => number = Date.now,
    private google: GoogleVerifier | null = null,
    /** Accepts a photo URL as an avatar (see photos.ts). */
    private photoAllowed: (url: unknown) => boolean = () => false,
  ) {}

  get googleEnabled() {
    return !!this.google;
  }

  private role(email: string): PublicUser['role'] {
    return this.adminEmails.includes(email) ? 'admin' : 'host';
  }

  private present(u: User): PublicUser {
    return { id: u.id, email: u.email, name: u.name, role: this.role(u.email), avatar: u.avatar, hasPassword: !!u.passwordHash, google: !!u.googleId };
  }

  private token(u: User) {
    return jwt.sign({ sub: u.id }, this.secret, { expiresIn: '30d', algorithm: 'HS256' });
  }

  async register(input: { email?: unknown; password?: unknown; name?: unknown; avatar?: unknown }) {
    const email = normEmail(input.email);
    if (!email) return { ok: false as const, error: 'bad_email' as AuthError };
    if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 200) {
      return { ok: false as const, error: 'bad_password' as AuthError };
    }
    const name = cleanName(input.name);
    if (!name) return { ok: false as const, error: 'bad_name' as AuthError };
    if (await this.users.byEmail(email)) return { ok: false as const, error: 'email_taken' as AuthError };
    const avatar = this.cleanAvatar(input.avatar);
    const user: User = {
      id: randomUUID(), email, name, passwordHash: await bcrypt.hash(input.password, 10), googleId: null, avatar: avatar === undefined ? null : avatar, createdAt: this.now(),
    };
    await this.users.create(user);
    return { ok: true as const, token: this.token(user), user: this.present(user) };
  }

  async login(input: { email?: unknown; password?: unknown }) {
    const email = normEmail(input.email);
    const user = email ? await this.users.byEmail(email) : null;
    // Same error (and similar work) whether the email exists or not.
    const ok = await bcrypt.compare(typeof input.password === 'string' ? input.password : '', user?.passwordHash ?? DUMMY_HASH);
    if (user && !user.passwordHash) return { ok: false as const, error: 'use_google' as AuthError };
    if (!user || !ok) return { ok: false as const, error: 'bad_credentials' as AuthError };
    return { ok: true as const, token: this.token(user), user: this.present(user) };
  }

  /**
   * Sign in (or sign up) with a Google ID token from the web button or the
   * apps. An existing account with the same verified email is linked.
   */
  async googleSignIn(idToken: unknown) {
    if (!this.google) return { ok: false as const, error: 'google_unavailable' as AuthError };
    const profile = typeof idToken === 'string' && idToken.length < 5000 ? await this.google(idToken) : null;
    const email = normEmail(profile?.email);
    if (!profile || !email || !profile.emailVerified) return { ok: false as const, error: 'bad_google' as AuthError };
    let user = await this.users.byGoogleId(profile.sub);
    let created = false;
    if (!user) {
      user = await this.users.byEmail(email);
      if (user) {
        await this.users.update(user.id, { googleId: profile.sub });
        user = { ...user, googleId: profile.sub };
      } else {
        const name = cleanName(profile.name?.slice(0, 20).trim()) ?? cleanName(email.split('@')[0].slice(0, 20)) ?? 'Player';
        const picture = profile.picture && this.photoAllowed(profile.picture) ? profile.picture : null;
        user = { id: randomUUID(), email, name, passwordHash: null, googleId: profile.sub, avatar: picture, createdAt: this.now() };
        await this.users.create(user);
        created = true;
      }
    }
    return { ok: true as const, created, token: this.token(user), user: this.present(user) };
  }

  /** Change the signed-in user's display name and/or profile picture. */
  async updateProfile(userId: string, input: { name?: unknown; avatar?: unknown }) {
    const user = await this.users.byId(userId);
    if (!user) return { ok: false as const, error: 'unauthorized' as AuthError };
    const patch: Partial<Pick<User, 'name' | 'avatar'>> = {};
    if (input.name !== undefined) {
      const name = cleanName(input.name);
      if (!name) return { ok: false as const, error: 'bad_name' as AuthError };
      patch.name = name;
    }
    if (input.avatar !== undefined) {
      const avatar = this.cleanAvatar(input.avatar);
      if (avatar === undefined) return { ok: false as const, error: 'bad_avatar' as AuthError };
      patch.avatar = avatar;
    }
    await this.users.update(user.id, patch);
    const next = { ...user, ...patch };
    return { ok: true as const, user: this.present(next), previousAvatar: patch.avatar !== undefined ? user.avatar : null };
  }

  /** null clears it; undefined means invalid. */
  private cleanAvatar(v: unknown): string | null | undefined {
    if (v === null || v === undefined) return null;
    if (avatarPreset(v)) return v as string;
    return this.photoAllowed(v) ? (v as string) : undefined;
  }

  /**
   * Deletes the signed-in user's account (Google Play requires this). The
   * password (or, for Google-only accounts, a fresh Google sign-in) is asked
   * again so a borrowed, unlocked phone can't do it. Existing tokens stop
   * working at once because verify() looks the user up.
   */
  async deleteAccount(userId: string, proof: { password?: unknown; googleIdToken?: unknown }) {
    const user = await this.users.byId(userId);
    let ok = false;
    if (user?.googleId && this.google && typeof proof.googleIdToken === 'string') {
      const p = await this.google(proof.googleIdToken);
      ok = !!p && p.sub === user.googleId && this.now() / 1000 - p.iat < REAUTH_SECONDS;
    } else {
      ok = await bcrypt.compare(typeof proof.password === 'string' ? proof.password : '', user?.passwordHash ?? DUMMY_HASH);
    }
    if (!user || !ok) return { ok: false as const, error: 'bad_credentials' as AuthError };
    await this.users.remove(user.id);
    return { ok: true as const, avatar: user.avatar };
  }

  /** The signed-in user for a bearer token, or null. */
  async verify(token: unknown): Promise<PublicUser | null> {
    if (typeof token !== 'string' || !token) return null;
    try {
      const payload = jwt.verify(token, this.secret, { algorithms: ['HS256'] }) as { sub?: string };
      const user = payload.sub ? await this.users.byId(payload.sub) : null;
      return user ? this.present(user) : null;
    } catch {
      return null;
    }
  }
}

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export function normEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export const bearer = (header: string | undefined) => (header?.startsWith('Bearer ') ? header.slice(7) : null);

/** Verifies Google ID tokens for our OAuth client ids (web, Android, iOS). */
export async function googleVerifier(clientIds: string[]): Promise<GoogleVerifier | null> {
  if (!clientIds.length) return null;
  const { OAuth2Client } = await import('google-auth-library');
  const client = new OAuth2Client();
  return async (idToken) => {
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: clientIds });
      const p = ticket.getPayload();
      if (!p?.sub || !p.email) return null;
      return { sub: p.sub, email: p.email, emailVerified: p.email_verified === true, name: p.name ?? null, picture: p.picture ?? null, iat: p.iat ?? 0 };
    } catch {
      return null;
    }
  };
}
