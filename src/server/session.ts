/**
 * Minimal signed-cookie session. The cookie holds an account id plus an HMAC
 * signature so it cannot be forged without the server's SESSION_SECRET.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "./config";

const SESSION_COOKIE = "sid";
const STATE_COOKIE = "oauth_state";

function sign(value: string): string {
  return createHmac("sha256", config.sessionSecret).update(value).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function parseCookies(req: Request): Map<string, string> {
  const map = new Map<string, string>();
  const header = req.headers.get("cookie");
  if (!header) return map;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) map.set(name, decodeURIComponent(value));
  }
  return map;
}

function makeCookie(
  name: string,
  value: string,
  opts: { maxAge?: number } = {},
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  return parts.join("; ");
}

/** Returns the logged-in account id from a valid session cookie, or null. */
export function getSessionAccountId(req: Request): number | null {
  const raw = parseCookies(req).get(SESSION_COOKIE);
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot === -1) return null;
  const id = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!safeEqual(sig, sign(id))) return null;
  const n = Number(id);
  return Number.isInteger(n) ? n : null;
}

export function sessionCookie(accountId: number): string {
  const id = String(accountId);
  return makeCookie(SESSION_COOKIE, `${id}.${sign(id)}`, { maxAge: 60 * 60 * 24 * 30 });
}

export function clearSessionCookie(): string {
  return makeCookie(SESSION_COOKIE, "", { maxAge: 0 });
}

// --- OAuth state (CSRF protection for the login redirect) ---

export function stateCookie(state: string): string {
  return makeCookie(STATE_COOKIE, `${state}.${sign(state)}`, { maxAge: 600 });
}

export function verifyState(req: Request, state: string): boolean {
  const raw = parseCookies(req).get(STATE_COOKIE);
  if (!raw || !state) return false;
  const dot = raw.lastIndexOf(".");
  if (dot === -1) return false;
  const value = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  return safeEqual(sig, sign(value)) && safeEqual(value, state);
}

export function clearStateCookie(): string {
  return makeCookie(STATE_COOKIE, "", { maxAge: 0 });
}
