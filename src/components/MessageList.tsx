import { displayName, formatDate } from "../format";
import type { MessageSummary } from "../types";

interface MessageListProps {
  messages: MessageSummary[];
  total: number;
  selectedId: number | null;
  loading: boolean;
  query: string;
  onQueryChange: (q: string) => void;
  onSelect: (id: number) => void;
  onLoadMore: () => void;
}

export function MessageList({
  messages,
  total,
  selectedId,
  loading,
  query,
  onQueryChange,
  onSelect,
  onLoadMore,
}: MessageListProps) {
  return (
    <div className="flex flex-col h-full min-h-0 border-r border-slate-200 bg-white">
      <div className="p-3 border-b border-slate-200">
        <input
          type="search"
          value={query}
          onChange={e => onQueryChange(e.target.value)}
          placeholder="Search subject, sender, snippet…"
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        />
        <div className="mt-2 text-xs text-slate-400">
          {total} archived message{total === 1 ? "" : "s"}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {messages.length === 0 && !loading && (
          <div className="p-6 text-center text-sm text-slate-400">
            No messages yet. Start watching or click “Sync now”.
          </div>
        )}

        <ul className="divide-y divide-slate-100">
          {messages.map(m => {
            const selected = m.id === selectedId;
            return (
              <li key={m.id}>
                <button
                  onClick={() => onSelect(m.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    selected ? "bg-blue-50" : "hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-slate-800 truncate">
                      {displayName(m.from)}
                    </span>
                    <span className="text-xs text-slate-400 shrink-0">
                      {formatDate(m.internalDate, m.date)}
                    </span>
                  </div>
                  <div className="text-sm text-slate-700 truncate">
                    {m.subject || "(no subject)"}
                  </div>
                  <div className="text-xs text-slate-400 truncate">{m.snippet}</div>
                  <div className="mt-1 flex items-center gap-2">
                    {m.attachmentCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                        📎 {m.attachmentCount}
                      </span>
                    )}
                    {m.deletedFromGmail && (
                      <span className="text-[10px] uppercase tracking-wide rounded bg-slate-200 text-slate-500 px-1.5 py-0.5">
                        {m.deleteMode === "permanent" ? "deleted" : "trashed"} in Gmail
                      </span>
                    )}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>

        {messages.length < total && (
          <div className="p-3">
            <button
              onClick={onLoadMore}
              disabled={loading}
              className="w-full rounded-lg border border-slate-300 text-sm py-2 hover:bg-slate-50 disabled:opacity-50"
            >
              {loading ? "Loading…" : "Load more"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
