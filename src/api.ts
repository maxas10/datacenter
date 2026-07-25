import type {
  MeResponse,
  MessageDetail,
  MessageSummary,
  SyncResult,
  WatchStatus,
} from "./types";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new HttpError(res.status, await safeText(res));
  return (await res.json()) as T;
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new HttpError(res.status, await safeText(res));
  return (await res.json()) as T;
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return res.statusText;
  }
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, body: string) {
    super(body || `HTTP ${status}`);
    this.status = status;
  }
}

export const api = {
  me: () => getJson<MeResponse>("/api/me"),

  login: (username: string, password: string) =>
    postJson<{ ok: boolean; user: { username: string } }>("/api/auth/login", {
      username,
      password,
    }),

  /** Ends the client session (and drops the Gmail account selection). */
  signOut: () => postJson<{ ok: boolean }>("/api/auth/logout"),

  messages: (q: string, offset: number, limit: number) =>
    getJson<{
      messages: MessageSummary[];
      total: number;
      limit: number;
      offset: number;
    }>(
      `/api/messages?q=${encodeURIComponent(q)}&offset=${offset}&limit=${limit}`,
    ),

  message: (id: number) => getJson<MessageDetail>(`/api/messages/${id}`),

  sync: () =>
    postJson<{ ok: boolean; result: SyncResult; status: WatchStatus }>("/api/sync"),

  watch: () => getJson<WatchStatus>("/api/watch"),

  setWatch: (action: "start" | "stop") =>
    postJson<WatchStatus>("/api/watch", { action }),

  deleteMessage: (id: number, mode: "trash" | "permanent") =>
    postJson<{ ok: boolean; mode: string }>(`/api/messages/${id}/delete`, { mode }),

  logout: () => postJson<{ ok: boolean }>("/api/logout"),
};
