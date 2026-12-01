// Host accounts (needed to open a public room) and admin access.
// Email + password, bcrypt hashes, JWTs. Admins are listed in ADMIN_EMAILS.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { cleanName } from './names';

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'host' | 'admin';
}

export interface UserStore {
  byEmail(email: string): Promise<User | null>;
  byId(id: string): Promise<User | null>;
  create(u: User): Promise<void>;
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
    async create(u) {
      users.set(u.id, u);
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
    passwordHash: String,
    createdAt: Date,
  }),
);

export function mongoUsers(): UserStore {
  const toUser = (d: Record<string, unknown> | null): User | null =>
    d ? { id: d._id as string, email: d.email as string, name: d.name as string, passwordHash: d.passwordHash as string, createdAt: new Date(d.createdAt as Date).getTime() } : null;
  return {
    async byEmail(email) {
      return toUser(await UserModel.findOne({ email }).lean());
    },
    async byId(id) {
      return toUser(await UserModel.findById(id).lean());
    },
    async create(u) {
      await UserModel.create({ _id: u.id, email: u.email, name: u.name, passwordHash: u.passwordHash, createdAt: new Date(u.createdAt) });
    },
    async remove(id) {
      await UserModel.deleteOne({ _id: id });
    },
  };
}

export type AuthError = 'bad_email' | 'bad_password' | 'bad_name' | 'email_taken' | 'bad_credentials' | 'unauthorized';

export class Auth {
  constructor(
    private users: UserStore,
    private secret: string,
    private adminEmails: string[],
    private now: () => number = Date.now,
  ) {}

  private role(email: string): PublicUser['role'] {
    return this.adminEmails.includes(email) ? 'admin' : 'host';
  }

  private present(u: User): PublicUser {
    return { id: u.id, email: u.email, name: u.name, role: this.role(u.email) };
  }

  private token(u: User) {
    return jwt.sign({ sub: u.id }, this.secret, { expiresIn: '30d', algorithm: 'HS256' });
  }

  async register(input: { email?: unknown; password?: unknown; name?: unknown }) {
    const email = normEmail(input.email);
    if (!email) return { ok: false as const, error: 'bad_email' as AuthError };
    if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 200) {
      return { ok: false as const, error: 'bad_password' as AuthError };
    }
    const name = cleanName(input.name);
    if (!name) return { ok: false as const, error: 'bad_name' as AuthError };
    if (await this.users.byEmail(email)) return { ok: false as const, error: 'email_taken' as AuthError };
    const user: User = { id: randomUUID(), email, name, passwordHash: await bcrypt.hash(input.password, 10), createdAt: this.now() };
    await this.users.create(user);
    return { ok: true as const, token: this.token(user), user: this.present(user) };
  }

  async login(input: { email?: unknown; password?: unknown }) {
    const email = normEmail(input.email);
    const user = email ? await this.users.byEmail(email) : null;
    // Same error (and similar work) whether the email exists or not.
    const ok = await bcrypt.compare(typeof input.password === 'string' ? input.password : '', user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) return { ok: false as const, error: 'bad_credentials' as AuthError };
    return { ok: true as const, token: this.token(user), user: this.present(user) };
  }

  /**
   * Deletes the signed-in user's account (Google Play requires this). The
   * password is asked again so a borrowed, unlocked phone can't do it.
   * Existing tokens stop working at once because verify() looks the user up.
   */
  async deleteAccount(userId: string, password: unknown) {
    const user = await this.users.byId(userId);
    const ok = await bcrypt.compare(typeof password === 'string' ? password : '', user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) return { ok: false as const, error: 'bad_credentials' as AuthError };
    await this.users.remove(user.id);
    return { ok: true as const };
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
