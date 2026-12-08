import { randomBytes } from 'node:crypto';
import { parseCloudinaryUrl, type CloudinaryConfig } from './photos';

/** A web origin allowed to connect: exact, or a pattern like https://zipplay-*.vercel.app (previews). */
export type Origin = string | RegExp;

export function parseOrigins(list: string): Origin[] {
  return list
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean)
    .map((o) => (o.includes('*') ? new RegExp(`^${o.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+')}$`) : o));
}

export interface Config {
  port: number;
  corsOrigins: Origin[];
  publicWebUrl: string;
  mongoUri: string | null;
  maxPlayers: number;
  /** Host away this long → host passes to the next connected player. */
  hostGraceMs: number;
  /** Room with nobody connected for this long is deleted. */
  idleRoomMs: number;
  maxPublicPlayers: number;
  jwtSecret: string;
  adminEmails: string[];
  /** Photo uploads; unset = preset avatars only. */
  cloudinary: CloudinaryConfig | null;
  /** OAuth client ids whose Google ID tokens we accept; empty = Google sign-in off. */
  googleClientIds: string[];
  /** Pause before a computer player moves. */
  botDelayMs: number;
}

export function loadConfig(env = process.env): Config {
  if (env.NODE_ENV === 'production' && !env.CORS_ORIGINS) {
    // Without this the real website would be refused. Fail loudly at boot instead.
    throw new Error('CORS_ORIGINS must be set in production (the web app URL, e.g. https://zipplay.vercel.app)');
  }
  if (env.NODE_ENV === 'production' && (!env.JWT_SECRET || env.JWT_SECRET.length < 32)) {
    throw new Error('JWT_SECRET must be set in production (a random string of 32+ characters)');
  }
  return {
    port: Number(env.PORT ?? 4000),
    corsOrigins: parseOrigins(env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:4173'),
    publicWebUrl: env.PUBLIC_WEB_URL ?? 'http://localhost:5173',
    mongoUri: env.MONGODB_URI || null,
    maxPlayers: Number(env.MAX_PLAYERS ?? 50),
    hostGraceMs: 60_000,
    idleRoomMs: 6 * 60 * 60_000,
    maxPublicPlayers: Number(env.MAX_PUBLIC_PLAYERS ?? 20),
    // Dev only: a fresh secret per run (sign-ins reset on restart). Production must set JWT_SECRET.
    jwtSecret: env.JWT_SECRET || randomBytes(32).toString('hex'),
    adminEmails: (env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
    cloudinary: parseCloudinaryUrl(env.CLOUDINARY_URL),
    googleClientIds: (env.GOOGLE_CLIENT_IDS ?? '').split(',').map((e) => e.trim()).filter(Boolean),
    botDelayMs: 900,
  };
}
