/**
 * SQLite storage layer, backed by Bun's built-in `bun:sqlite`.
 *
 * The database file lives under `data/` (git-ignored). Attachment bytes are
 * stored inline as BLOBs to keep the archive self-contained in one file.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config";

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath, { create: true });

// Better concurrency + durability for a long-running server.
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    access_token  TEXT,
    refresh_token TEXT,
    expiry        INTEGER,          -- ms epoch when access_token expires
    history_id    TEXT,             -- last synced Gmail historyId
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id         INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    gmail_id           TEXT NOT NULL,
    thread_id          TEXT,
    subject            TEXT,
    from_addr          TEXT,
    to_addr            TEXT,
    cc_addr            TEXT,
    date_header        TEXT,
    internal_date      INTEGER,      -- ms epoch
    snippet            TEXT,
    labels             TEXT,         -- JSON array
    body_html          TEXT,
    body_text          TEXT,
    size_estimate      INTEGER,
    deleted_from_gmail INTEGER NOT NULL DEFAULT 0,
    delete_mode        TEXT,         -- 'trash' | 'permanent' once deleted
    created_at         INTEGER NOT NULL,
    UNIQUE(account_id, gmail_id)
  );

  CREATE INDEX IF NOT EXISTS idx_messages_account_date
    ON messages(account_id, internal_date DESC);

  CREATE TABLE IF NOT EXISTS attachments (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id          INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    gmail_attachment_id TEXT,
    filename            TEXT,
    mime_type           TEXT,
    content_id          TEXT,        -- normalized (no angle brackets) for cid: refs
    is_inline           INTEGER NOT NULL DEFAULT 0,
    size                INTEGER,
    data                BLOB,
    created_at          INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_attachments_message
    ON attachments(message_id);
`);

export interface AccountRow {
  id: number;
  email: string;
  access_token: string | null;
  refresh_token: string | null;
  expiry: number | null;
  history_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: number;
  account_id: number;
  gmail_id: string;
  thread_id: string | null;
  subject: string | null;
  from_addr: string | null;
  to_addr: string | null;
  cc_addr: string | null;
  date_header: string | null;
  internal_date: number | null;
  snippet: string | null;
  labels: string | null;
  body_html: string | null;
  body_text: string | null;
  size_estimate: number | null;
  deleted_from_gmail: number;
  delete_mode: string | null;
  created_at: number;
}

export interface AttachmentRow {
  id: number;
  message_id: number;
  gmail_attachment_id: string | null;
  filename: string | null;
  mime_type: string | null;
  content_id: string | null;
  is_inline: number;
  size: number | null;
  data: Uint8Array | null;
  created_at: number;
}

export function getAccountById(id: number): AccountRow | null {
  return db.query("SELECT * FROM accounts WHERE id = ?").get(id) as AccountRow | null;
}

export function getAccountByEmail(email: string): AccountRow | null {
  return db
    .query("SELECT * FROM accounts WHERE email = ?")
    .get(email) as AccountRow | null;
}

export function listAccounts(): AccountRow[] {
  return db.query("SELECT * FROM accounts ORDER BY id").all() as AccountRow[];
}

/** Insert or update an account by email, returning the stored row. */
export function upsertAccount(input: {
  email: string;
  access_token: string;
  refresh_token: string | null;
  expiry: number | null;
}): AccountRow {
  const now = Date.now();
  const existing = getAccountByEmail(input.email);
  if (existing) {
    // Keep the previous refresh token if Google did not return a new one
    // (it only issues refresh tokens on the first consent).
    const refresh = input.refresh_token ?? existing.refresh_token;
    db.query(
      `UPDATE accounts
         SET access_token = ?, refresh_token = ?, expiry = ?, updated_at = ?
       WHERE id = ?`,
    ).run(input.access_token, refresh, input.expiry, now, existing.id);
    return getAccountById(existing.id)!;
  }
  db.query(
    `INSERT INTO accounts (email, access_token, refresh_token, expiry, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(input.email, input.access_token, input.refresh_token, input.expiry, now, now);
  return getAccountByEmail(input.email)!;
}

export function updateAccountTokens(
  id: number,
  access_token: string,
  expiry: number | null,
): void {
  db.query(
    "UPDATE accounts SET access_token = ?, expiry = ?, updated_at = ? WHERE id = ?",
  ).run(access_token, expiry, Date.now(), id);
}

export function updateAccountHistoryId(id: number, historyId: string | null): void {
  db.query("UPDATE accounts SET history_id = ?, updated_at = ? WHERE id = ?").run(
    historyId,
    Date.now(),
    id,
  );
}

export function messageExists(accountId: number, gmailId: string): boolean {
  const row = db
    .query("SELECT 1 FROM messages WHERE account_id = ? AND gmail_id = ?")
    .get(accountId, gmailId);
  return row != null;
}
