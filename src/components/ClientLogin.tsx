import { useState } from "react";
import { api, HttpError } from "../api";

interface ClientLoginProps {
  onSuccess: (username: string) => void;
}

/**
 * The gate that stands in front of everything else. Nothing about the archive
 * is fetched or rendered until this succeeds.
 */
export function ClientLogin({ onSuccess }: ClientLoginProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.login(username.trim(), password);
      onSuccess(res.user.username);
    } catch (err) {
      setPassword("");
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen grid place-items-center p-6 bg-slate-50">
      <form
        onSubmit={submit}
        className="w-full max-w-sm bg-white rounded-2xl shadow-lg border border-slate-200 p-8"
      >
        <div className="text-center">
          <div className="text-4xl mb-2">🔒</div>
          <h1 className="text-2xl font-bold text-slate-900">Gmail Archive</h1>
          <p className="mt-2 text-slate-500 text-sm">Sign in to access the archive.</p>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-6 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3"
          >
            {error}
          </div>
        )}

        <label className="block mt-6 text-sm font-medium text-slate-700">
          Username
          <input
            type="text"
            value={username}
            onChange={e => setUsername(e.target.value)}
            autoComplete="username"
            autoFocus
            required
            disabled={busy}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:bg-slate-50"
          />
        </label>

        <label className="block mt-4 text-sm font-medium text-slate-700">
          Password
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            autoComplete="current-password"
            required
            disabled={busy}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:bg-slate-50"
          />
        </label>

        <button
          type="submit"
          disabled={busy || !username.trim() || !password}
          className="mt-6 w-full rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold px-5 py-3 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

function messageFor(err: unknown): string {
  if (err instanceof HttpError) {
    if (err.status === 401) return "Incorrect username or password.";
    if (err.status === 429) {
      return "Too many failed attempts. Wait a few minutes and try again.";
    }
    if (err.status === 503) {
      return "No client logins exist on the server yet. Create one with: bun scripts/user.ts add <username>";
    }
    if (err.status === 403) return "Request blocked. Reload the page and try again.";
  }
  return "Could not sign in. Check your connection and try again.";
}
