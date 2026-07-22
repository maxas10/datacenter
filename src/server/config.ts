/**
 * Central configuration, sourced from environment variables.
 *
 * Copy `.env.example` to `.env` and fill in your Google OAuth credentials.
 * Bun automatically loads `.env` files, so no dotenv package is needed.
 */

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** Like `??` but also treats empty/whitespace-only env values as unset. */
function str(value: string | undefined, fallback: string): string {
  return value && value.trim() ? value.trim() : fallback;
}

const PORT = int(process.env.PORT, 3000);

export const config = {
  port: PORT,

  // Google OAuth2 credentials (create at https://console.cloud.google.com/).
  googleClientId: str(process.env.GOOGLE_CLIENT_ID, ""),
  googleClientSecret: str(process.env.GOOGLE_CLIENT_SECRET, ""),
  googleRedirectUri: str(
    process.env.GOOGLE_REDIRECT_URI,
    `http://localhost:${PORT}/auth/google/callback`,
  ),

  // Full-mail scope is required to permanently delete. It also covers read +
  // trash, so a single scope powers every feature. Add yourself as a "test
  // user" on the OAuth consent screen to use it without app verification.
  scopes: ["https://mail.google.com/"],

  // Secret used to sign the session cookie. MUST be set to a long random value
  // in any real deployment; a random per-process fallback is used otherwise
  // (which logs everyone out on restart).
  sessionSecret: str(
    process.env.SESSION_SECRET,
    crypto.randomUUID() + crypto.randomUUID(),
  ),

  // Deletion behaviour.
  //   trash     -> messages.trash  (reversible, recoverable from Gmail Trash)
  //   permanent -> messages.delete (irreversible)
  deleteMode: (process.env.DELETE_MODE === "permanent" ? "permanent" : "trash") as
    | "trash"
    | "permanent",

  // When true, each newly archived message is deleted from Gmail automatically
  // during a sync. Off by default so nothing leaves Gmail unless you ask.
  autoDeleteAfterArchive: bool(process.env.AUTO_DELETE_AFTER_ARCHIVE, false),

  // Background watch loop.
  watchIntervalSeconds: int(process.env.WATCH_INTERVAL_SECONDS, 60),

  // Cap on how many recent messages the very first sync of an account pulls in,
  // so we never try to download an entire mailbox at once.
  syncMaxMessages: int(process.env.SYNC_MAX_MESSAGES, 50),

  dbPath: str(process.env.DB_PATH, "data/app.db"),
};

export function googleConfigured(): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}
