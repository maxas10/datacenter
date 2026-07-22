/**
 * Fetching messages from Gmail into the local database, plus the background
 * "watch" loop that polls each account on an interval.
 */

import { config } from "./config";
import { db, getAccountById, messageExists } from "./db";
import {
  deleteMessage,
  getAttachmentData,
  getMessage,
  getProfile,
  listHistory,
  listMessages,
  GmailApiError,
} from "./google";
import { extractHeaders, parsePayload } from "./parse";

export interface SyncResult {
  added: number;
  autoDeleted: number;
  errors: string[];
}

/** Mark a stored message as removed from Gmail. */
export function markMessageDeleted(
  messageDbId: number,
  mode: "trash" | "permanent",
): void {
  db.query(
    "UPDATE messages SET deleted_from_gmail = 1, delete_mode = ? WHERE id = ?",
  ).run(mode, messageDbId);
}

/**
 * Fetch one Gmail message and store it (with all attachment bytes) locally.
 * Returns the new local message id, or null if it was already archived.
 */
async function archiveMessage(
  accountId: number,
  gmailId: string,
): Promise<number | null> {
  if (messageExists(accountId, gmailId)) return null;

  const msg = await getMessage(accountId, gmailId);
  const parsed = parsePayload(msg.payload);
  const headers = extractHeaders(msg.payload);

  // Download every attachment's bytes up front (outside the DB transaction,
  // since transactions here are synchronous).
  const attachments = await Promise.all(
    parsed.attachments.map(async att => {
      let bytes = att.inlineData ?? null;
      if (!bytes && att.attachmentId) {
        try {
          bytes = await getAttachmentData(accountId, gmailId, att.attachmentId);
        } catch {
          bytes = null; // keep metadata even if the download fails
        }
      }
      return { att, bytes };
    }),
  );

  const now = Date.now();
  const internalDate = msg.internalDate ? Number(msg.internalDate) : null;

  const insert = db.transaction(() => {
    const res = db
      .query(
        `INSERT INTO messages
           (account_id, gmail_id, thread_id, subject, from_addr, to_addr, cc_addr,
            date_header, internal_date, snippet, labels, body_html, body_text,
            size_estimate, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        accountId,
        msg.id,
        msg.threadId ?? null,
        headers.subject,
        headers.from,
        headers.to,
        headers.cc,
        headers.date,
        internalDate,
        msg.snippet ?? "",
        JSON.stringify(msg.labelIds ?? []),
        parsed.html || null,
        parsed.text || null,
        msg.sizeEstimate ?? null,
        now,
      );
    const messageDbId = Number(res.lastInsertRowid);

    const attStmt = db.query(
      `INSERT INTO attachments
         (message_id, gmail_attachment_id, filename, mime_type, content_id,
          is_inline, size, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const { att, bytes } of attachments) {
      attStmt.run(
        messageDbId,
        att.attachmentId ?? null,
        att.filename ?? null,
        att.mimeType,
        att.contentId ?? null,
        att.isInline ? 1 : 0,
        bytes ? bytes.length : (att.size ?? null),
        bytes ?? null,
        now,
      );
    }
    return messageDbId;
  });

  return insert();
}

/** Sync one account. Uses the History API when possible, else a bounded list. */
export async function syncAccount(accountId: number): Promise<SyncResult> {
  const account = getAccountById(accountId);
  if (!account) throw new Error(`Unknown account ${accountId}`);

  const result: SyncResult = { added: 0, autoDeleted: 0, errors: [] };
  let idsToFetch: string[];

  if (!account.history_id) {
    // First sync: pull the most recent messages as a baseline.
    const list = await listMessages(accountId, { maxResults: config.syncMaxMessages });
    idsToFetch = (list.messages ?? []).map(m => m.id);
  } else {
    // Incremental sync via the History API.
    try {
      const ids = new Set<string>();
      let pageToken: string | undefined;
      do {
        const hist = await listHistory(accountId, account.history_id, pageToken);
        for (const rec of hist.history ?? []) {
          for (const added of rec.messagesAdded ?? []) ids.add(added.message.id);
        }
        pageToken = hist.nextPageToken;
      } while (pageToken);
      idsToFetch = [...ids];
    } catch (err) {
      // A 404 means the stored historyId is too old to use; reset and restart.
      if (err instanceof GmailApiError && err.status === 404) {
        db.query("UPDATE accounts SET history_id = NULL WHERE id = ?").run(accountId);
        return syncAccount(accountId);
      }
      throw err;
    }
  }

  for (const gmailId of idsToFetch) {
    try {
      const messageDbId = await archiveMessage(accountId, gmailId);
      if (messageDbId === null) continue;
      result.added++;
      if (config.autoDeleteAfterArchive) {
        await deleteMessage(accountId, gmailId, config.deleteMode);
        markMessageDeleted(messageDbId, config.deleteMode);
        result.autoDeleted++;
      }
    } catch (err) {
      result.errors.push(`${gmailId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  // Advance the baseline to Gmail's current historyId.
  try {
    const profile = await getProfile(accountId);
    db.query("UPDATE accounts SET history_id = ? WHERE id = ?").run(
      profile.historyId,
      accountId,
    );
  } catch (err) {
    result.errors.push(`profile: ${err instanceof Error ? err.message : err}`);
  }

  return result;
}

// --- Watch controller -------------------------------------------------------

interface WatchState {
  running: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  lastResult: SyncResult | null;
  lastError: string | null;
}

const timers = new Map<number, ReturnType<typeof setInterval>>();
const states = new Map<number, WatchState>();

function stateFor(accountId: number): WatchState {
  let s = states.get(accountId);
  if (!s) {
    s = { running: false, syncing: false, lastSyncAt: null, lastResult: null, lastError: null };
    states.set(accountId, s);
  }
  return s;
}

/** Run a sync now, guarding against overlapping runs. Returns the result. */
export async function syncNow(accountId: number): Promise<SyncResult> {
  const state = stateFor(accountId);
  if (state.syncing) return state.lastResult ?? { added: 0, autoDeleted: 0, errors: [] };
  state.syncing = true;
  try {
    const result = await syncAccount(accountId);
    state.lastResult = result;
    state.lastError = null;
    state.lastSyncAt = Date.now();
    return result;
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err);
    state.lastSyncAt = Date.now();
    throw err;
  } finally {
    state.syncing = false;
  }
}

export function startWatch(accountId: number): void {
  const state = stateFor(accountId);
  state.running = true;
  if (!timers.has(accountId)) {
    const timer = setInterval(() => {
      void syncNow(accountId).catch(() => {});
    }, config.watchIntervalSeconds * 1000);
    timers.set(accountId, timer);
  }
  // Kick off an immediate sync so the user sees results without waiting.
  void syncNow(accountId).catch(() => {});
}

export function stopWatch(accountId: number): void {
  const timer = timers.get(accountId);
  if (timer) {
    clearInterval(timer);
    timers.delete(accountId);
  }
  stateFor(accountId).running = false;
}

export function watchStatus(accountId: number) {
  const state = stateFor(accountId);
  return {
    running: timers.has(accountId),
    syncing: state.syncing,
    lastSyncAt: state.lastSyncAt,
    lastResult: state.lastResult,
    lastError: state.lastError,
    intervalSeconds: config.watchIntervalSeconds,
    autoDeleteAfterArchive: config.autoDeleteAfterArchive,
    deleteMode: config.deleteMode,
  };
}
