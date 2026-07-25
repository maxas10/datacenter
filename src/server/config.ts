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

/** Comma/whitespace separated list -> lowercased, de-duplicated array. */
function list(value: string | undefined): string[] {
  if (!value) return [];
  const items = value
    .split(/[,\s]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(items)];
}

const PORT = int(process.env.PORT, 3000);

// Public origin the app is reached at, e.g. https://mail.mseung.dev. Used to
// build the OAuth redirect URI and to decide whether cookies get `Secure`.
// Empty means "local only" (http://localhost:PORT).
const PUBLIC_URL = str(process.env.PUBLIC_URL, "").replace(/\/+$/, "");
const ORIGIN = PUBLIC_URL || `http://localhost:${PORT}`;

export const config = {
  port: PORT,

  publicUrl: PUBLIC_URL,
  origin: ORIGIN,

  // Behind Cloudflare Tunnel the browser speaks HTTPS but this process is
  // handed plain HTTP, so `Secure` cannot be inferred per-request — it is
  // driven by the public origin (override with COOKIE_SECURE if needed).
  cookieSecure: bool(process.env.COOKIE_SECURE, ORIGIN.startsWith("https://")),

  // Only these Google accounts may complete the OAuth flow and be archived.
  // Empty means "no restriction", which is only safe on a private machine —
  // requirePublicSafety() below refuses to start a public server without it.
  allowedGoogleEmails: list(process.env.ALLOWED_GOOGLE_EMAILS),

  // Failed client logins allowed per username+IP before a temporary lockout.
  loginMaxAttempts: int(process.env.LOGIN_MAX_ATTEMPTS, 8),
  loginWindowSeconds: int(process.env.LOGIN_WINDOW_SECONDS, 900),

  // How long a client login stays valid.
  sessionTtlSeconds: int(process.env.SESSION_TTL_SECONDS, 60 * 60 * 24 * 14),

  // Trust Cloudflare's CF-Connecting-IP / X-Forwarded-For for rate limiting.
  // Only enable when something you control actually sets those headers.
  trustProxy: bool(process.env.TRUST_PROXY, Boolean(PUBLIC_URL)),

  // Google OAuth2 credentials (create at https://console.cloud.google.com/).
  googleClientId: str(process.env.GOOGLE_CLIENT_ID, ""),
  googleClientSecret: str(process.env.GOOGLE_CLIENT_SECRET, ""),
  googleRedirectUri: str(
    process.env.GOOGLE_REDIRECT_URI,
    `${ORIGIN}/auth/google/callback`,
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

/**
 * Guard rails for internet-facing deployments. This archive holds full message
 * bodies, attachments and Google refresh tokens, so a misconfigured public
 * server is worse than one that refuses to start. Returns fatal problems.
 */
export function publicDeploymentProblems(): string[] {
  if (!config.publicUrl) return [];
  const problems: string[] = [];

  if (!process.env.SESSION_SECRET?.trim()) {
    problems.push(
      "SESSION_SECRET is not set. A public deployment must have a fixed, long random secret " +
        "(generate one with: openssl rand -hex 32).",
    );
  } else if (process.env.SESSION_SECRET.trim().length < 32) {
    problems.push("SESSION_SECRET is shorter than 32 characters; use a longer random value.");
  }

  if (config.allowedGoogleEmails.length === 0) {
    problems.push(
      "ALLOWED_GOOGLE_EMAILS is empty. Without an allowlist, anyone who gets past the client " +
        "login could attach an arbitrary Google account. Set it to your own address(es).",
    );
  }

  if (!config.publicUrl.startsWith("https://")) {
    problems.push(`PUBLIC_URL must be https:// for a public deployment (got ${config.publicUrl}).`);
  }

  return problems;
}
