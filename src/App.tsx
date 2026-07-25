import { useCallback, useEffect, useState } from "react";
import "./index.css";
import { api, HttpError } from "./api";
import { ClientLogin } from "./components/ClientLogin";
import { Login } from "./components/Login";
import { MessageList } from "./components/MessageList";
import { MessageView } from "./components/MessageView";
import { timeAgo } from "./format";
import type {
  MeResponse,
  MessageDetail,
  MessageSummary,
  WatchStatus,
} from "./types";

const LIMIT = 50;

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [meLoading, setMeLoading] = useState(true);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [listLoading, setListLoading] = useState(false);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [watch, setWatch] = useState<WatchStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  // Two gates: the client login, then the Gmail account attached to it.
  const signedIn = Boolean(me?.user);
  const loggedIn = signedIn && Boolean(me?.account);

  const loadList = useCallback(
    async (q: string, append: boolean, curLen = 0) => {
      setListLoading(true);
      try {
        const res = await api.messages(q, append ? curLen : 0, LIMIT);
        setTotal(res.total);
        setMessages(prev => (append ? [...prev, ...res.messages] : res.messages));
      } catch (e) {
        if (e instanceof HttpError && e.status === 401) {
          // Could be an expired client session or a dropped Gmail account —
          // ask the server which, so we show the right screen.
          api.me().then(setMe).catch(() => setMe(null));
        } else {
          setBanner("Failed to load messages.");
        }
      } finally {
        setListLoading(false);
      }
    },
    [],
  );

  // Initial: who am I, and surface any ?error= from the OAuth redirect.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get("error");
    if (err) {
      setLoginError(err);
      window.history.replaceState({}, "", window.location.pathname);
    }
    api
      .me()
      .then(setMe)
      .catch(() => setMe({ user: null, account: null, googleConfigured: false }))
      .finally(() => setMeLoading(false));
  }, []);

  // On login, load the first page + watch status.
  useEffect(() => {
    if (!loggedIn) return;
    loadList("", false);
    api.watch().then(setWatch).catch(() => {});
  }, [loggedIn, loadList]);

  // Debounced search.
  useEffect(() => {
    if (!loggedIn) return;
    const t = setTimeout(() => loadList(query, false), 300);
    return () => clearTimeout(t);
  }, [query, loggedIn, loadList]);

  // While watching, refresh the list and status on the poll interval.
  useEffect(() => {
    if (!loggedIn || !watch?.running) return;
    const ms = Math.max((watch.intervalSeconds || 60) * 1000, 5000);
    const t = setInterval(() => {
      api.watch().then(setWatch).catch(() => {});
      loadList(query, false);
    }, ms);
    return () => clearInterval(t);
  }, [loggedIn, watch?.running, watch?.intervalSeconds, query, loadList]);

  // Load the selected message's detail.
  useEffect(() => {
    if (selectedId === null) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    api
      .message(selectedId)
      .then(setDetail)
      .catch(() => setDetail(null))
      .finally(() => setDetailLoading(false));
  }, [selectedId]);

  const handleSync = async () => {
    setSyncing(true);
    setBanner(null);
    try {
      const res = await api.sync();
      setWatch(res.status);
      await loadList(query, false);
      const r = res.result;
      setBanner(
        r.added === 0
          ? "No new messages."
          : `Archived ${r.added} new message${r.added === 1 ? "" : "s"}` +
              (r.autoDeleted ? `, removed ${r.autoDeleted} from Gmail` : "") +
              ".",
      );
    } catch (e) {
      setBanner(`Sync failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      setSyncing(false);
    }
  };

  const toggleWatch = async () => {
    const next = watch?.running ? "stop" : "start";
    try {
      const status = await api.setWatch(next);
      setWatch(status);
      if (next === "start") setTimeout(() => loadList(query, false), 2000);
    } catch (e) {
      setBanner(`Could not ${next} watching: ${e instanceof Error ? e.message : e}`);
    }
  };

  const resetView = () => {
    setMessages([]);
    setTotal(0);
    setQuery("");
    setSelectedId(null);
    setDetail(null);
    setWatch(null);
    setBanner(null);
  };

  /** Sign out of the client login entirely (also drops the Gmail account). */
  const handleSignOut = async () => {
    try {
      await api.signOut();
    } finally {
      setMe(m => ({ user: null, account: null, googleConfigured: m?.googleConfigured ?? true }));
      resetView();
    }
  };

  /** Detach the Gmail account but stay signed in as the client. */
  const handleDisconnectGmail = async () => {
    try {
      await api.logout();
    } finally {
      setMe(m => (m ? { ...m, account: null } : m));
      resetView();
    }
  };

  const handleLoginSuccess = (username: string) => {
    setLoginError(null);
    setMe(m => ({
      user: { username },
      account: null,
      googleConfigured: m?.googleConfigured ?? true,
    }));
    // Pick up the Gmail account if this browser already had one attached.
    api.me().then(setMe).catch(() => {});
  };

  const handleDelete = async (id: number, mode: "trash" | "permanent") => {
    await api.deleteMessage(id, mode);
    setDetail(d =>
      d && d.message.id === id
        ? { ...d, message: { ...d.message, deletedFromGmail: true, deleteMode: mode } }
        : d,
    );
    setMessages(ms =>
      ms.map(m =>
        m.id === id ? { ...m, deletedFromGmail: true, deleteMode: mode } : m,
      ),
    );
  };

  if (meLoading) {
    return (
      <div className="min-h-screen grid place-items-center text-slate-400">Loading…</div>
    );
  }

  // Gate 1: the client login.
  if (!signedIn) {
    return <ClientLogin onSuccess={handleLoginSuccess} />;
  }

  // Gate 2: attach a Gmail account to archive.
  if (!loggedIn) {
    return (
      <Login
        googleConfigured={me?.googleConfigured ?? false}
        error={loginError}
        username={me?.user?.username ?? null}
        onSignOut={handleSignOut}
      />
    );
  }

  return (
    <div className="h-screen flex flex-col">
      <header className="flex items-center gap-3 px-4 py-2.5 bg-white border-b border-slate-200 shrink-0">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <span>📥</span>
          <span className="hidden sm:inline">Gmail Archive</span>
        </div>

        <div className="flex items-center gap-2 ml-2">
          <button
            onClick={toggleWatch}
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium border transition-colors ${
              watch?.running
                ? "bg-green-50 border-green-300 text-green-700 hover:bg-green-100"
                : "bg-slate-50 border-slate-300 text-slate-600 hover:bg-slate-100"
            }`}
            title={
              watch?.running
                ? `Watching every ${watch.intervalSeconds}s`
                : "Not watching"
            }
          >
            <span
              className={`h-2 w-2 rounded-full ${
                watch?.running ? "bg-green-500 animate-pulse" : "bg-slate-400"
              }`}
            />
            {watch?.running ? "Watching" : "Watch"}
          </button>

          <button
            onClick={handleSync}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {syncing ? "Syncing…" : "Sync now"}
          </button>
        </div>

        {watch?.autoDeleteAfterArchive && (
          <span className="hidden md:inline text-xs rounded bg-amber-100 text-amber-800 px-2 py-1">
            Auto-delete after archive is ON ({watch.deleteMode})
          </span>
        )}

        <div className="ml-auto flex items-center gap-3">
          <span className="hidden sm:block text-xs text-slate-400">
            last sync {timeAgo(watch?.lastSyncAt ?? null)}
          </span>
          <span className="hidden sm:block text-sm text-slate-600">
            {me?.account?.email}
          </span>
          <button
            onClick={handleDisconnectGmail}
            className="hidden sm:block text-sm text-slate-500 hover:text-slate-800"
            title="Detach this Gmail account but stay signed in"
          >
            Disconnect
          </button>
          <button
            onClick={handleSignOut}
            className="text-sm text-slate-500 hover:text-slate-800"
            title={`Signed in as ${me?.user?.username}`}
          >
            Sign out
          </button>
        </div>
      </header>

      {banner && (
        <div className="px-4 py-2 bg-blue-50 text-blue-800 text-sm border-b border-blue-100 flex items-center justify-between">
          <span>{banner}</span>
          <button
            onClick={() => setBanner(null)}
            className="text-blue-500 hover:text-blue-700"
          >
            ✕
          </button>
        </div>
      )}
      {watch?.lastError && (
        <div className="px-4 py-2 bg-red-50 text-red-700 text-sm border-b border-red-100">
          Watch error: {watch.lastError}
        </div>
      )}

      <main className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[380px_1fr]">
        <div className="min-h-0 hidden md:block">
          <MessageList
            messages={messages}
            total={total}
            selectedId={selectedId}
            loading={listLoading}
            query={query}
            onQueryChange={setQuery}
            onSelect={setSelectedId}
            onLoadMore={() => loadList(query, true, messages.length)}
          />
        </div>

        {/* On small screens, show either the list or the open message. */}
        <div className="min-h-0 md:hidden">
          {selectedId === null ? (
            <MessageList
              messages={messages}
              total={total}
              selectedId={selectedId}
              loading={listLoading}
              query={query}
              onQueryChange={setQuery}
              onSelect={setSelectedId}
              onLoadMore={() => loadList(query, true, messages.length)}
            />
          ) : (
            <div className="flex flex-col h-full min-h-0">
              <button
                onClick={() => setSelectedId(null)}
                className="text-left px-4 py-2 text-sm text-blue-600 border-b border-slate-200 bg-white"
              >
                ← Back to list
              </button>
              <div className="flex-1 min-h-0">
                <MessageView
                  detail={detail}
                  loading={detailLoading}
                  defaultDeleteMode={watch?.deleteMode ?? "trash"}
                  onDelete={handleDelete}
                />
              </div>
            </div>
          )}
        </div>

        <div className="min-h-0 hidden md:block">
          <MessageView
            detail={detail}
            loading={detailLoading}
            defaultDeleteMode={watch?.deleteMode ?? "trash"}
            onDelete={handleDelete}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
