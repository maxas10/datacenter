/**
 * Throwaway HTTP integration test: boots the real server against a scratch DB
 * and exercises auth guarding, attachment download, inline previews, range
 * requests, and the CSP-sandbox protection on script-capable inline types.
 */
process.env.DB_PATH = "data/_httpcheck.db";
process.env.SESSION_SECRET = "http-check-secret";
process.env.PORT = "3210";
process.env.NODE_ENV = "production";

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
const cookie = sessionCookie(account.id).split(";")[0]!;
const authed = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { headers: { cookie, ...headers } });

// Auth guard
const noAuth = await fetch(`${base}/api/messages/${messageId}/inline/${imgId}`);
assert("http: inline endpoint 401 without session", noAuth.status === 401);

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
