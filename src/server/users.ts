/**
 * Client login: password hashing, server-side sessions, and brute-force
 * throttling. This is the gate that stands in front of the whole app once it
 * is reachable from the internet — everything else (Gmail OAuth, the archive,
 * attachments) sits behind a valid session issued here.
 */

import { createHash, randomBytes } from "node:crypto";
import { config } from "./config";
import {
  countUsers,
  deleteExpiredSessions,
  deleteSession,
  deleteSessionsForUser,
  getSession,
  getUserById,
  getUserByUsername,
  insertSession,
  insertUser,
  setUserPassword,
  touchUserLogin,
  type UserRow,
} from "./db";

/** Argon2id via Bun's built-in password hashing (no extra dependency). */
const HASH_OPTIONS = { algorithm: "argon2id" } as const;

export const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;
export const MIN_PASSWORD_LENGTH = 12;

export function validateUsername(username: string): string | null {
  if (!USERNAME_RE.test(username)) {
    return "Username must be 3-32 characters, using letters, numbers, dot, dash or underscore.";
  }
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > 256) return "Password must be at most 256 characters.";
  return null;
}

export async function createUser(username: string, password: string): Promise<UserRow> {
  const badName = validateUsername(username);
  if (badName) throw new Error(badName);
  const badPass = validatePassword(password);
  if (badPass) throw new Error(badPass);
  if (getUserByUsername(username)) {
    throw new Error(`User "${username}" already exists.`);
  }
  return insertUser(username, await Bun.password.hash(password, HASH_OPTIONS));
}

export async function changePassword(user: UserRow, password: string): Promise<void> {
  const bad = validatePassword(password);
  if (bad) throw new Error(bad);
  setUserPassword(user.id, await Bun.password.hash(password, HASH_OPTIONS));
}

export function hasUsers(): boolean {
  return countUsers() > 0;
}

/**
 * Verify a username/password pair. Always runs a hash comparison — even for
 * an unknown username — so response time does not reveal which usernames
 * exist.
 */
// Hashed at startup from a random value so it is guaranteed valid and uses the
// exact same cost parameters as a real one — a hardcoded literal risks failing
// to parse, which would return early and reintroduce the timing signal.
const DUMMY_HASH = await Bun.password.hash(
  randomBytes(32).toString("hex"),
  HASH_OPTIONS,
);

export async function verifyLogin(
  username: string,
  password: string,
): Promise<UserRow | null> {
  const user = getUserByUsername(username);
  const hash = user?.password_hash ?? DUMMY_HASH;
  let ok = false;
  try {
    ok = await Bun.password.verify(password, hash);
  } catch {
    ok = false; // malformed stored hash
  }
  if (!ok || !user) return null;
  touchUserLogin(user.id);
  return user;
}

// --- Sessions ---------------------------------------------------------------

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface IssuedSession {
  token: string;
  expiresAt: number;
  maxAge: number;
}

export function issueSession(userId: number, userAgent: string | null): IssuedSession {
  // Opportunistic cleanup; the table stays tiny either way.
  deleteExpiredSessions();
  const token = randomBytes(32).toString("base64url");
  const maxAge = config.sessionTtlSeconds;
  const expiresAt = Date.now() + maxAge * 1000;
  insertSession(hashToken(token), userId, expiresAt, userAgent?.slice(0, 256) ?? null);
  return { token, expiresAt, maxAge };
}

/** Resolve a raw cookie token to a live user, or null. */
export function userForToken(token: string | undefined): UserRow | null {
  if (!token) return null;
  const row = getSession(hashToken(token));
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    deleteSession(row.token_hash);
    return null;
  }
  return getUserById(row.user_id);
}

export function revokeSession(token: string | undefined): void {
  if (token) deleteSession(hashToken(token));
}

export function revokeAllSessions(userId: number): void {
  deleteSessionsForUser(userId);
}

// --- Login throttling -------------------------------------------------------

interface Attempt {
  count: number;
  first: number;
  blockedUntil: number;
}

const attempts = new Map<string, Attempt>();

/** Client IP for rate limiting; only trusts proxy headers when configured. */
export function clientIp(req: Request, fallback?: string | null): string {
  if (config.trustProxy) {
    const cf = req.headers.get("cf-connecting-ip");
    if (cf) return cf.trim();
    const xff = req.headers.get("x-forwarded-for");
    if (xff) return xff.split(",")[0]!.trim();
  }
  return fallback ?? "unknown";
}

function prune(now: number): void {
  if (attempts.size < 1000) return;
  for (const [key, a] of attempts) {
    if (a.blockedUntil < now && now - a.first > config.loginWindowSeconds * 1000) {
      attempts.delete(key);
    }
  }
}

/** Seconds remaining in a lockout, or 0 if the attempt may proceed. */
export function loginBlockedFor(key: string): number {
  const a = attempts.get(key);
  if (!a) return 0;
  const now = Date.now();
  if (a.blockedUntil > now) return Math.ceil((a.blockedUntil - now) / 1000);
  return 0;
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  prune(now);
  const windowMs = config.loginWindowSeconds * 1000;
  const a = attempts.get(key);
  if (!a || now - a.first > windowMs) {
    attempts.set(key, { count: 1, first: now, blockedUntil: 0 });
    return;
  }
  a.count += 1;
  if (a.count >= config.loginMaxAttempts) {
    // Back off harder the longer someone keeps guessing, capped at the window.
    const over = a.count - config.loginMaxAttempts;
    const penalty = Math.min(30 * 2 ** over, config.loginWindowSeconds) * 1000;
    a.blockedUntil = now + penalty;
  }
}

export function clearLoginFailures(key: string): void {
  attempts.delete(key);
}
