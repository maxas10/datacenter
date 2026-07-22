/** Throwaway test: storage layer round-trips messages + attachment BLOBs. */
process.env.DB_PATH = "data/_dbcheck.db";

import { rmSync } from "node:fs";

function assert(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) process.exitCode = 1;
}

const { db, upsertAccount, getAccountByEmail, messageExists } = await import(
  "../src/server/db"
);

const account = upsertAccount({
  email: "tester@example.com",
  access_token: "tok",
  refresh_token: "refresh",
  expiry: Date.now() + 3600_000,
});
assert("db: account inserted", account.id > 0);
assert("db: refresh token kept on re-upsert", (() => {
  const again = upsertAccount({
    email: "tester@example.com",
    access_token: "tok2",
    refresh_token: null, // Google often omits it on re-consent
    expiry: Date.now() + 3600_000,
  });
  return getAccountByEmail("tester@example.com")?.refresh_token === "refresh" &&
    again.id === account.id;
})());

const now = Date.now();
const msgRes = db
  .query(
    `INSERT INTO messages (account_id, gmail_id, subject, internal_date, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
  .run(account.id, "gmail-abc", "Hi", now, now);
const messageId = Number(msgRes.lastInsertRowid);
assert("db: message inserted", messageId > 0);
assert("db: messageExists true", messageExists(account.id, "gmail-abc"));
assert("db: messageExists false for unknown", !messageExists(account.id, "nope"));

const payloadBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 42]);
db.query(
  `INSERT INTO attachments (message_id, filename, mime_type, is_inline, size, data, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?)`,
).run(messageId, "logo.png", "image/png", 0, payloadBytes.length, payloadBytes, now);

const row = db
  .query("SELECT data, size FROM attachments WHERE message_id = ?")
  .get(messageId) as { data: Uint8Array; size: number };
const back = new Uint8Array(row.data);
assert("db: blob size preserved", row.size === payloadBytes.length);
assert(
  "db: blob bytes round-trip",
  back.length === payloadBytes.length && back.every((v, i) => v === payloadBytes[i]),
);

// Cascade delete: removing the message removes its attachments.
db.query("DELETE FROM messages WHERE id = ?").run(messageId);
const remaining = db
  .query("SELECT COUNT(*) AS c FROM attachments WHERE message_id = ?")
  .get(messageId) as { c: number };
assert("db: attachments cascade-deleted with message", remaining.c === 0);

db.close();
rmSync("data/_dbcheck.db", { force: true });
rmSync("data/_dbcheck.db-shm", { force: true });
rmSync("data/_dbcheck.db-wal", { force: true });
