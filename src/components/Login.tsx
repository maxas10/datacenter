interface LoginProps {
  googleConfigured: boolean;
  error: string | null;
  /** The signed-in client, shown so it is clear which login is active. */
  username: string | null;
  onSignOut: () => void;
}

const ERROR_TEXT: Record<string, string> = {
  not_configured:
    "Google OAuth is not configured on the server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to your .env file.",
  invalid_state: "Login could not be verified (state mismatch). Please try again.",
  auth_failed: "Sign-in failed while exchanging the authorization code. Please try again.",
  access_denied: "You declined the permission request.",
  login_required: "Your session expired. Please sign in again.",
  email_not_allowed:
    "That Google account is not on this server's allowlist. Ask the administrator to add it to ALLOWED_GOOGLE_EMAILS.",
};

export function Login({ googleConfigured, error, username, onSignOut }: LoginProps) {
  const message = error ? (ERROR_TEXT[error] ?? `Sign-in error: ${error}`) : null;

  return (
    <div className="min-h-screen grid place-items-center p-6">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-lg border border-slate-200 p-8 text-center">
        <div className="text-4xl mb-2">📥</div>
        <h1 className="text-2xl font-bold text-slate-900">Gmail Archive</h1>
        <p className="mt-2 text-slate-500 text-sm">
          Connect a Gmail account to archive. Messages and attachments are stored on
          this server and browsable here — images and all.
        </p>

        {message && (
          <div className="mt-6 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3 text-left">
            {message}
          </div>
        )}

        {googleConfigured ? (
          <a
            href="/auth/google"
            className="mt-8 inline-flex items-center justify-center gap-2 w-full rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold px-5 py-3 transition-colors"
          >
            <GoogleGlyph />
            Sign in with Google
          </a>
        ) : (
          <div className="mt-8 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm px-4 py-3 text-left">
            The server has no Google credentials yet. See <code>README.md</code> for
            setup, then restart the server.
          </div>
        )}

        <p className="mt-6 text-xs text-slate-400">
          Requests full Gmail access so it can read, archive, and delete messages on
          your behalf.
        </p>

        {username && (
          <div className="mt-6 pt-4 border-t border-slate-200 flex items-center justify-center gap-2 text-xs text-slate-400">
            <span>
              Signed in as <span className="font-medium text-slate-600">{username}</span>
            </span>
            <span aria-hidden>·</span>
            <button onClick={onSignOut} className="text-slate-500 hover:text-slate-800 underline">
              Sign out
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function GoogleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.4 29.3 35 24 35c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 5.1 29.6 3 24 3 12.4 3 3 12.4 3 24s9.4 21 21 21 21-9.4 21-21c0-1.3-.1-2.5-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 5.1 29.6 3 24 3 16 3 9.1 7.6 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 45c5.2 0 9.9-2 13.5-5.2l-6.2-5.3C29.2 35.9 26.7 37 24 37c-5.3 0-9.7-2.6-11.3-6.9l-6.5 5C9 41.3 15.9 45 24 45z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4 5.5l6.2 5.3C41.4 36.9 45 31 45 24c0-1.3-.1-2.5-.4-3.5z"
      />
    </svg>
  );
}
