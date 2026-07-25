/**
 * HTTP route handlers. These are wired into Bun.serve in `src/index.ts`.
 */

import type { BunRequest } from "bun";
import { config, googleConfigured } from "./config";
import {
  db,
  getAccountById,
  upsertAccount,
  type AttachmentRow,
  type MessageRow,
} from "./db";
import {
  buildAuthUrl,
  deleteMessage,
  exchangeCode,
  fetchProfileWithToken,
} from "./google";
import { renderMessageBody } from "./parse";
import {
  clearSessionCookie,
  clearStateCookie,
  clearUserCookie,
  getSessionAccountId,
  getUserToken,
  sessionCookie,
  stateCookie,
  userCookie,
  verifyState,
} from "./session";
import {
  markMessageDeleted,
  startWatch,
  stopWatch,
  syncNow,
  watchStatus,
} from "./sync";
import {
  clearLoginFailures,
  clientIp,
  hasUsers,
  issueSession,
  loginBlockedFor,
  recordLoginFailure,
  revokeSession,
  userForToken,
  verifyLogin,
} from "./users";
import type { UserRow } from "./db";

function json(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(data), { status, headers });
}

function requireAccount(req: Request): number | Response {
  // Belt and braces: every data route is already wrapped in `gate`, but this
  // makes a route that someone forgets to wrap fail closed rather than open.
  if (!currentUser(req)) return json({ error: "login_required" }, 401);
  const id = getSessionAccountId(req);
  if (id === null || !getAccountById(id)) {
    return json({ error: "unauthorized" }, 401);
  }
  return id;
}

function redirect(location: string, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Location", location);
  return new Response(null, { status: 302, headers });
}

// --- Client login gate ------------------------------------------------------

/** The logged-in client user, or null. */
export function currentUser(req: Request): UserRow | null {
  return userForToken(getUserToken(req));
}

/**
 * Rejects cross-site state-changing requests. SameSite=Lax already stops the
 * cookie from riding along on a cross-site POST; this is a cheap second check
 * now that the server is internet-facing.
 */
function originAllowed(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser client or same-origin navigation
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

/**
 * Wraps a handler so it only runs for a logged-in client. `mode` picks the
 * failure shape: JSON for the API, a redirect for browser navigations.
 */
export function gate<T extends Request>(
  handler: (req: T) => Response | Promise<Response>,
  mode: "json" | "redirect" = "json",
): (req: T) => Response | Promise<Response> {
  return (req: T) => {
    if (!currentUser(req)) {
      return mode === "redirect"
        ? redirect("/?error=login_required")
        : json({ error: "login_required" }, 401);
    }
    if (req.method !== "GET" && req.method !== "HEAD" && !originAllowed(req)) {
      return json({ error: "bad_origin" }, 403);
    }
    return handler(req);
  };
}

// --- Auth -------------------------------------------------------------------

export function me(req: Request): Response {
  const user = currentUser(req);
  if (!user) {
    // Nothing about the archive is revealed before login.
    return json({ user: null, account: null, googleConfigured: googleConfigured() });
  }
  const id = getSessionAccountId(req);
  const account = id !== null ? getAccountById(id) : null;
  return json({
    user: { username: user.username },
    account: account ? { email: account.email } : null,
    googleConfigured: googleConfigured(),
  });
}

export async function clientLogin(req: Request): Promise<Response> {
  if (!originAllowed(req)) return json({ error: "bad_origin" }, 403);

  if (!hasUsers()) {
    return json(
      {
        error: "no_users",
        message:
          "No client logins exist yet. Create one on the server with: bun scripts/user.ts add <username>",
      },
      503,
    );
  }

  let username = "";
  let password = "";
  try {
    const body = (await req.json()) as { username?: string; password?: string };
    username = (body?.username ?? "").trim();
    password = body?.password ?? "";
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  if (!username || !password) {
    return json({ error: "missing_credentials" }, 400);
  }

  // Throttle per username+IP so one noisy client cannot lock out another user.
  const key = `${username.toLowerCase()}|${clientIp(req)}`;
  const blocked = loginBlockedFor(key);
  if (blocked > 0) {
    return json({ error: "rate_limited", retryAfter: blocked }, 429, {
      "Retry-After": String(blocked),
    });
  }

  const user = await verifyLogin(username, password);
  if (!user) {
    recordLoginFailure(key);
    // Deliberately vague: never reveal whether the username exists.
    return json({ error: "invalid_credentials" }, 401);
  }

  clearLoginFailures(key);
  const session = issueSession(user.id, req.headers.get("user-agent"));
  return json({ ok: true, user: { username: user.username } }, 200, {
    "Set-Cookie": userCookie(session.token, session.maxAge),
  });
}

export function clientLogout(req: Request): Response {
  revokeSession(getUserToken(req));
  const headers = new Headers();
  // Drop the Gmail account selection too, so the next client starts clean.
  headers.append("Set-Cookie", clearUserCookie());
  headers.append("Set-Cookie", clearSessionCookie());
  return json({ ok: true }, 200, headers);
}

export function authStart(): Response {
  if (!googleConfigured()) {
    return redirect("/?error=not_configured");
  }
  const state = crypto.randomUUID();
  return redirect(buildAuthUrl(state), { "Set-Cookie": stateCookie(state) });
}

export async function authCallback(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";

  const headers = new Headers();
  headers.append("Set-Cookie", clearStateCookie());

  if (error) return redirect(`/?error=${encodeURIComponent(error)}`, headers);
  if (!code || !verifyState(req, state)) {
    return redirect("/?error=invalid_state", headers);
  }

  try {
    const tokens = await exchangeCode(code);
    const profile = await fetchProfileWithToken(tokens.access_token);

    // Only allowlisted mailboxes may be attached. Without this, a client login
    // would be enough to point the archiver at any Google account.
    const allowed = config.allowedGoogleEmails;
    if (allowed.length > 0 && !allowed.includes(profile.emailAddress.toLowerCase())) {
      console.warn(`Rejected OAuth for non-allowlisted account: ${profile.emailAddress}`);
      return redirect("/?error=email_not_allowed", headers);
    }

    const account = upsertAccount({
      email: profile.emailAddress,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? null,
      expiry: Date.now() + tokens.expires_in * 1000,
    });
    headers.append("Set-Cookie", sessionCookie(account.id));
    return redirect("/", headers);
  } catch (err) {
    console.error("OAuth callback failed:", err);
    return redirect("/?error=auth_failed", headers);
  }
}

export function logout(req: Request): Response {
  const id = getSessionAccountId(req);
  if (id !== null) stopWatch(id);
  return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
}

// --- Messages ---------------------------------------------------------------

export function listMessagesHandler(req: Request): Response {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;

  const url = new URL(req.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
  const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
  const q = (url.searchParams.get("q") ?? "").trim();

  const where = ["account_id = ?"];
  const params: (string | number)[] = [accountId];
  if (q) {
    where.push("(subject LIKE ? OR from_addr LIKE ? OR to_addr LIKE ? OR snippet LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const whereSql = where.join(" AND ");

  const total = (
    db.query(`SELECT COUNT(*) AS c FROM messages WHERE ${whereSql}`).get(...params) as {
      c: number;
    }
  ).c;

  const rows = db
    .query(
      `SELECT id, gmail_id, subject, from_addr, to_addr, date_header, internal_date,
              snippet, labels, deleted_from_gmail, delete_mode,
              (SELECT COUNT(*) FROM attachments a
                 WHERE a.message_id = messages.id AND a.is_inline = 0) AS attachment_count
         FROM messages
        WHERE ${whereSql}
        ORDER BY internal_date DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as (MessageRow & { attachment_count: number })[];

  const messages = rows.map(r => ({
    id: r.id,
    subject: r.subject,
    from: r.from_addr,
    to: r.to_addr,
    date: r.date_header,
    internalDate: r.internal_date,
    snippet: r.snippet,
    labels: safeLabels(r.labels),
    attachmentCount: r.attachment_count,
    deletedFromGmail: r.deleted_from_gmail === 1,
    deleteMode: r.delete_mode,
  }));

  return json({ messages, total, limit, offset });
}

export function getMessageHandler(req: BunRequest): Response {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  const id = Number(req.params.id);

  const msg = db
    .query("SELECT * FROM messages WHERE id = ? AND account_id = ?")
    .get(id, accountId) as MessageRow | null;
  if (!msg) return json({ error: "not_found" }, 404);

  const atts = db
    .query(
      `SELECT id, filename, mime_type, content_id, is_inline, size
         FROM attachments WHERE message_id = ? ORDER BY is_inline, id`,
    )
    .all(id) as Pick<
    AttachmentRow,
    "id" | "filename" | "mime_type" | "content_id" | "is_inline" | "size"
  >[];

  return json({
    message: {
      id: msg.id,
      subject: msg.subject,
      from: msg.from_addr,
      to: msg.to_addr,
      cc: msg.cc_addr,
      date: msg.date_header,
      internalDate: msg.internal_date,
      snippet: msg.snippet,
      labels: safeLabels(msg.labels),
      hasHtml: Boolean(msg.body_html),
      deletedFromGmail: msg.deleted_from_gmail === 1,
      deleteMode: msg.delete_mode,
    },
    attachments: atts.map(a => ({
      id: a.id,
      filename: a.filename,
      mimeType: a.mime_type,
      isInline: a.is_inline === 1,
      size: a.size,
      downloadUrl: `/api/messages/${id}/attachments/${a.id}`,
      previewUrl: `/api/messages/${id}/inline/${a.id}`,
    })),
  });
}

/** Sanitized HTML body for the sandboxed viewer iframe. */
export function messageBodyHandler(req: BunRequest): Response {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  const id = Number(req.params.id);

  const msg = db
    .query(
      "SELECT id, body_html, body_text FROM messages WHERE id = ? AND account_id = ?",
    )
    .get(id, accountId) as
    | Pick<MessageRow, "id" | "body_html" | "body_text">
    | null;
  if (!msg) return new Response("Not found", { status: 404 });

  const atts = db
    .query("SELECT * FROM attachments WHERE message_id = ?")
    .all(id) as AttachmentRow[];

  const html = renderMessageBody(id, msg.body_html, msg.body_text, atts);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // No scripts, no plugins; images from anywhere (remote + local inline).
      "Content-Security-Policy":
        "default-src 'none'; img-src * data:; style-src 'unsafe-inline' https:; font-src * data:; media-src *;",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function serveAttachment(req: BunRequest, disposition: "inline" | "attachment"): Response {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  const messageId = Number(req.params.id);
  const attId = Number(req.params.attId);

  const att = db
    .query(
      `SELECT a.* FROM attachments a
         JOIN messages m ON a.message_id = m.id
        WHERE a.id = ? AND m.id = ? AND m.account_id = ?`,
    )
    .get(attId, messageId, accountId) as AttachmentRow | null;

  if (!att || !att.data) return new Response("Not found", { status: 404 });

  const name = att.filename || `attachment-${att.id}`;
  const mime = (att.mime_type || "application/octet-stream").toLowerCase();
  const headers: Record<string, string> = {
    "Content-Type": mime,
    "X-Content-Type-Options": "nosniff",
  };
  if (disposition === "attachment") {
    headers["Content-Disposition"] =
      `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    headers["Content-Length"] = String(att.data.length);
    return new Response(att.data, { headers });
  }

  headers["Content-Disposition"] = `inline; filename*=UTF-8''${encodeURIComponent(name)}`;
  headers["Cache-Control"] = "private, max-age=3600";
  headers["Accept-Ranges"] = "bytes";
  // Neutralize direct navigation to script-capable types (HTML, SVG, XML): the
  // CSP only applies when the response becomes a document, so <img>/<video>/
  // <audio> subresource use is unaffected. PDFs are exempt because Chromium's
  // viewer will not render inside a sandboxed context.
  if (mime !== "application/pdf") {
    headers["Content-Security-Policy"] = "sandbox";
  }

  // Minimal single-range support so <video>/<audio> can seek.
  const range = req.headers.get("range");
  const total = att.data.length;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : NaN;
      let end = m[2] ? Number(m[2]) : NaN;
      if (Number.isNaN(start)) {
        // suffix form: bytes=-N (last N bytes)
        start = Math.max(total - Number(m[2]), 0);
        end = total - 1;
      } else {
        end = Number.isNaN(end) ? total - 1 : Math.min(end, total - 1);
      }
      if (start >= total || start > end) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${total}` },
        });
      }
      headers["Content-Range"] = `bytes ${start}-${end}/${total}`;
      headers["Content-Length"] = String(end - start + 1);
      return new Response(att.data.slice(start, end + 1), { status: 206, headers });
    }
  }

  headers["Content-Length"] = String(total);
  return new Response(att.data, { headers });
}

export function inlineHandler(req: BunRequest): Response {
  return serveAttachment(req, "inline");
}

export function attachmentHandler(req: BunRequest): Response {
  return serveAttachment(req, "attachment");
}

export async function deleteMessageHandler(req: BunRequest): Promise<Response> {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  const id = Number(req.params.id);

  const msg = db
    .query("SELECT id, gmail_id FROM messages WHERE id = ? AND account_id = ?")
    .get(id, accountId) as Pick<MessageRow, "id" | "gmail_id"> | null;
  if (!msg) return json({ error: "not_found" }, 404);

  let mode: "trash" | "permanent" = config.deleteMode;
  try {
    const body = (await req.json()) as { mode?: string };
    if (body?.mode === "permanent" || body?.mode === "trash") mode = body.mode;
  } catch {
    // no/invalid body -> use configured default
  }

  try {
    await deleteMessage(accountId, msg.gmail_id, mode);
    markMessageDeleted(id, mode);
    return json({ ok: true, mode });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
}

// --- Watch / sync -----------------------------------------------------------

export async function syncHandler(req: Request): Promise<Response> {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  try {
    const result = await syncNow(accountId);
    return json({ ok: true, result, status: watchStatus(accountId) });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
}

export function watchGet(req: Request): Response {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  return json(watchStatus(accountId));
}

export async function watchPost(req: Request): Promise<Response> {
  const accountId = requireAccount(req);
  if (accountId instanceof Response) return accountId;
  let action = "";
  try {
    const body = (await req.json()) as { action?: string };
    action = body?.action ?? "";
  } catch {
    /* ignore */
  }
  if (action === "start") startWatch(accountId);
  else if (action === "stop") stopWatch(accountId);
  else return json({ error: "action must be 'start' or 'stop'" }, 400);
  return json(watchStatus(accountId));
}

function safeLabels(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
