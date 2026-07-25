/**
 * Throwaway HTTP integration test: boots the real server against a scratch DB
 * and exercises auth guarding, attachment download, inline previews, range
 * requests, and the CSP-sandbox protection on script-capable inline types.
 */
process.env.DB_PATH = "data/_httpcheck.db";
process.env.SESSION_SECRET = "http-check-secret";
process.env.PORT = "3210";
process.env.NODE_ENV = "production";
// Bun auto-loads .env, which in a deployed checkout sets PUBLIC_URL. Clear it
// so this suite always runs in local mode: otherwise the public-deployment
// safety checks abort the server, and Secure cookies would not survive the
// plain-http requests below.
process.env.PUBLIC_URL = "";
process.env.ALLOWED_GOOGLE_EMAILS = "";

import { rmSync } from "node:fs";
for (const suffix of ["", "-shm", "-wal"]) {
  rmSync(`data/_httpcheck.db${suffix}`, { force: true });
}

function assert(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) process.exitCode = 1;
}

const { db, upsertAccount } = await import("../src/server/db");
const { sessionCookie } = await import("../src/server/session");
const { createUser, issueSession } = await import("../src/server/users");

// A client login now gates everything; create one and mint a session for it.
const user = await createUser("checkuser", "correct-horse-battery-staple");
const userToken = issueSession(user.id, "http-check").token;

const account = upsertAccount({
  email: "http@example.com",
  access_token: "tok",
  refresh_token: "refresh",
  expiry: Date.now() + 3600_000,
});
const now = Date.now();
const msgRes = db
  .query(
    `INSERT INTO messages (account_id, gmail_id, subject, body_html, internal_date, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  .run(account.id, "g1", "Media test", "<p>hello</p>", now, now);
const messageId = Number(msgRes.lastInsertRowid);

const bytes = new Uint8Array(100);
for (let i = 0; i < 100; i++) bytes[i] = i;

function insertAttachment(filename: string, mime: string): number {
  const res = db
    .query(
      `INSERT INTO attachments (message_id, filename, mime_type, is_inline, size, data, created_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(messageId, filename, mime, bytes.length, bytes, now);
  return Number(res.lastInsertRowid);
}

const imgId = insertAttachment("pic.png", "image/png");
const pdfId = insertAttachment("doc.pdf", "application/pdf");
const htmlId = insertAttachment("evil.html", "text/html");

await import("../src/index"); // starts the server on PORT 3210

const base = "http://localhost:3210";
const gmailCookie = sessionCookie(account.id).split(";")[0]!;
const clientCookie = `uid=${userToken}`;
const cookie = `${clientCookie}; ${gmailCookie}`;
const authed = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { headers: { cookie, ...headers } });

// --- Client login gate ------------------------------------------------------

const anon = await fetch(`${base}/api/messages/${messageId}/inline/${imgId}`);
assert("gate: inline endpoint 401 with no cookies at all", anon.status === 401);

// The important regression: a valid Gmail session must NOT be enough on its
// own, or the public deployment would be wide open to a forged/stale sid.
const gmailOnly = await fetch(`${base}/api/messages/${messageId}/inline/${imgId}`, {
  headers: { cookie: gmailCookie },
});
assert("gate: 401 with a Gmail session but no client login", gmailOnly.status === 401);

const listAnon = await fetch(`${base}/api/messages`);
assert("gate: message list 401 without client login", listAnon.status === 401);

const syncAnon = await fetch(`${base}/api/sync`, { method: "POST" });
assert("gate: sync 401 without client login", syncAnon.status === 401);

// OAuth start must be gated too, otherwise a stranger could kick off a Google
// consent flow against this server's client credentials.
const oauthAnon = await fetch(`${base}/auth/google`, { redirect: "manual" });
assert(
  "gate: /auth/google redirects to login when signed out",
  oauthAnon.status === 302 &&
    (oauthAnon.headers.get("location") ?? "").includes("login_required"),
);

// /api/me is deliberately open, but must reveal nothing before login.
const meAnon = await fetch(`${base}/api/me`);
const meAnonBody = (await meAnon.json()) as { user: unknown; account: unknown };
assert(
  "gate: /api/me reveals no user or account when signed out",
  meAnon.status === 200 && meAnonBody.user === null && meAnonBody.account === null,
);

// --- Login endpoint ---------------------------------------------------------

const badLogin = await fetch(`${base}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "checkuser", password: "wrong-password-here" }),
});
assert("login: wrong password rejected", badLogin.status === 401);
assert(
  "login: failure sets no cookie",
  badLogin.headers.get("set-cookie") === null,
);

const unknownUser = await fetch(`${base}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "nobody", password: "wrong-password-here" }),
});
const badBody = (await badLogin.clone().json().catch(() => ({}))) as { error?: string };
const unknownBody = (await unknownUser.json()) as { error?: string };
assert(
  "login: unknown user is indistinguishable from wrong password",
  unknownUser.status === badLogin.status && unknownBody.error === badBody.error,
);

const goodLogin = await fetch(`${base}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    username: "checkuser",
    password: "correct-horse-battery-staple",
  }),
});
const setCookie = goodLogin.headers.get("set-cookie") ?? "";
assert("login: correct password accepted", goodLogin.status === 200);
assert("login: issues a uid cookie", setCookie.includes("uid="));
assert("login: session cookie is HttpOnly", /httponly/i.test(setCookie));
assert("login: session cookie is SameSite=Lax", /samesite=lax/i.test(setCookie));

// Cross-site POSTs are rejected even when a valid cookie is presented.
const crossOrigin = await fetch(`${base}/api/sync`, {
  method: "POST",
  headers: { cookie, Origin: "https://evil.example" },
});
assert("gate: cross-origin POST rejected", crossOrigin.status === 403);

// A revoked session stops working immediately (this is what a signed-cookie
// session could not do, and why sessions are stored server-side).
const throwaway = issueSession(user.id, "throwaway").token;
const throwawayCookie = `uid=${throwaway}; ${gmailCookie}`;
const beforeRevoke = await fetch(`${base}/api/messages`, {
  headers: { cookie: throwawayCookie },
});
const { revokeSession } = await import("../src/server/users");
revokeSession(throwaway);
const afterRevoke = await fetch(`${base}/api/messages`, {
  headers: { cookie: throwawayCookie },
});
assert(
  "session: works before revocation and fails after",
  beforeRevoke.status === 200 && afterRevoke.status === 401,
);

// Message detail exposes preview + download URLs
const detailRes = await authed(`/api/messages/${messageId}`);
const detail = (await detailRes.json()) as { attachments: { previewUrl: string }[] };
assert("http: detail returns 200", detailRes.status === 200);
assert(
  "http: attachments carry previewUrl",
  detail.attachments.every(a => a.previewUrl.includes("/inline/")),
);

// Download (attachment disposition)
const dl = await authed(`/api/messages/${messageId}/attachments/${imgId}`);
assert("http: download 200", dl.status === 200);
assert(
  "http: download has attachment disposition",
  (dl.headers.get("content-disposition") ?? "").startsWith("attachment"),
);
assert("http: download full body", (await dl.arrayBuffer()).byteLength === 100);

// Inline preview (image)
const inline = await authed(`/api/messages/${messageId}/inline/${imgId}`);
assert("http: inline 200", inline.status === 200);
assert("http: inline content-type", inline.headers.get("content-type") === "image/png");
assert(
  "http: inline advertises range support",
  inline.headers.get("accept-ranges") === "bytes",
);
assert(
  "http: inline non-pdf is CSP-sandboxed",
  inline.headers.get("content-security-policy") === "sandbox",
);

// HTML attachment cannot become same-origin XSS when viewed inline
const evil = await authed(`/api/messages/${messageId}/inline/${htmlId}`);
assert(
  "http: html attachment CSP-sandboxed",
  evil.headers.get("content-security-policy") === "sandbox",
);

// PDF is exempt from CSP sandbox so the browser viewer renders
const pdf = await authed(`/api/messages/${messageId}/inline/${pdfId}`);
assert(
  "http: pdf has no CSP sandbox",
  pdf.headers.get("content-security-policy") === null,
);

// Range requests
const mid = await authed(`/api/messages/${messageId}/inline/${imgId}`, {
  Range: "bytes=10-19",
});
const midBody = new Uint8Array(await mid.arrayBuffer());
assert("http: range 206", mid.status === 206);
assert(
  "http: range content-range header",
  mid.headers.get("content-range") === "bytes 10-19/100",
);
assert(
  "http: range body slice correct",
  midBody.length === 10 && midBody[0] === 10 && midBody[9] === 19,
);

const suffix = await authed(`/api/messages/${messageId}/inline/${imgId}`, {
  Range: "bytes=-5",
});
const suffixBody = new Uint8Array(await suffix.arrayBuffer());
assert(
  "http: suffix range returns last bytes",
  suffix.status === 206 &&
    suffix.headers.get("content-range") === "bytes 95-99/100" &&
    suffixBody.length === 5 &&
    suffixBody[4] === 99,
);

const openEnded = await authed(`/api/messages/${messageId}/inline/${imgId}`, {
  Range: "bytes=90-",
});
assert(
  "http: open-ended range",
  openEnded.status === 206 &&
    openEnded.headers.get("content-range") === "bytes 90-99/100",
);

const bad = await authed(`/api/messages/${messageId}/inline/${imgId}`, {
  Range: "bytes=200-300",
});
assert(
  "http: unsatisfiable range 416",
  bad.status === 416 && bad.headers.get("content-range") === "bytes */100",
);

db.close();
process.exit(process.exitCode ?? 0);
