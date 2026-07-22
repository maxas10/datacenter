/**
 * Google OAuth2 + Gmail REST API client, implemented with plain fetch so the
 * project needs no heavyweight Google SDK.
 */

import { config } from "./config";
import {
  type AccountRow,
  getAccountById,
  updateAccountTokens,
} from "./db";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
}

/** Build the Google consent URL the browser is redirected to for login. */
export function buildAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: config.googleRedirectUri,
    response_type: "code",
    scope: config.scopes.join(" "),
    access_type: "offline", // request a refresh token
    include_granted_scopes: "true",
    prompt: "consent", // force refresh-token issuance on re-consent
    state,
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

/** Exchange an authorization code for tokens. */
export async function exchangeCode(code: string): Promise<TokenResponse> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: config.googleRedirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) {
    throw new Error(`Token exchange failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as TokenResponse;
}

async function refreshAccessToken(account: AccountRow): Promise<string> {
  if (!account.refresh_token) {
    throw new Error(
      `Account ${account.email} has no refresh token; please log in again.`,
    );
  }
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: account.refresh_token,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    throw new Error(`Token refresh failed: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as TokenResponse;
  const expiry = Date.now() + data.expires_in * 1000;
  updateAccountTokens(account.id, data.access_token, expiry);
  return data.access_token;
}

/** Return a valid access token, refreshing it first if it is expired/expiring. */
export async function getAccessToken(accountId: number): Promise<string> {
  const account = getAccountById(accountId);
  if (!account) throw new Error(`Unknown account ${accountId}`);
  const skew = 60_000; // refresh a minute early
  if (account.access_token && account.expiry && account.expiry - skew > Date.now()) {
    return account.access_token;
  }
  return refreshAccessToken(account);
}

async function gmailFetch(
  accountId: number,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const token = await getAccessToken(accountId);
  return fetch(`${GMAIL_BASE}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}` },
  });
}

async function gmailJson<T>(
  accountId: number,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await gmailFetch(accountId, path, init);
  if (!res.ok) {
    throw new GmailApiError(res.status, await res.text());
  }
  return (await res.json()) as T;
}

export class GmailApiError extends Error {
  status: number;
  constructor(status: number, body: string) {
    super(`Gmail API error ${status}: ${body}`);
    this.status = status;
  }
}

// --- Gmail resource types (only the fields we use) ---

export interface GmailProfile {
  emailAddress: string;
  historyId: string;
}

export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  sizeEstimate?: number;
  payload?: GmailPart;
}

export function getProfile(accountId: number): Promise<GmailProfile> {
  return gmailJson<GmailProfile>(accountId, "/profile");
}

/** Fetch the profile using a raw access token (used during OAuth callback). */
export async function fetchProfileWithToken(accessToken: string): Promise<GmailProfile> {
  const res = await fetch(`${GMAIL_BASE}/profile`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new GmailApiError(res.status, await res.text());
  return (await res.json()) as GmailProfile;
}

export function listMessages(
  accountId: number,
  opts: { maxResults?: number; pageToken?: string; q?: string } = {},
): Promise<{ messages?: { id: string }[]; nextPageToken?: string }> {
  const params = new URLSearchParams();
  if (opts.maxResults) params.set("maxResults", String(opts.maxResults));
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  if (opts.q) params.set("q", opts.q);
  return gmailJson(accountId, `/messages?${params.toString()}`);
}

export function getMessage(accountId: number, id: string): Promise<GmailMessage> {
  return gmailJson<GmailMessage>(accountId, `/messages/${id}?format=full`);
}

export async function getAttachmentData(
  accountId: number,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const data = await gmailJson<{ data: string; size: number }>(
    accountId,
    `/messages/${messageId}/attachments/${attachmentId}`,
  );
  return base64UrlToBytes(data.data);
}

export interface GmailHistoryResponse {
  history?: {
    messagesAdded?: { message: { id: string } }[];
  }[];
  nextPageToken?: string;
  historyId?: string;
}

export function listHistory(
  accountId: number,
  startHistoryId: string,
  pageToken?: string,
): Promise<GmailHistoryResponse> {
  const params = new URLSearchParams({
    startHistoryId,
    historyTypes: "messageAdded",
  });
  if (pageToken) params.set("pageToken", pageToken);
  return gmailJson<GmailHistoryResponse>(accountId, `/history?${params.toString()}`);
}

/** Trash a message (reversible) or permanently delete it. */
export async function deleteMessage(
  accountId: number,
  id: string,
  mode: "trash" | "permanent",
): Promise<void> {
  if (mode === "permanent") {
    const res = await gmailFetch(accountId, `/messages/${id}`, { method: "DELETE" });
    // 204 No Content on success.
    if (!res.ok && res.status !== 204) {
      throw new GmailApiError(res.status, await res.text());
    }
  } else {
    const res = await gmailFetch(accountId, `/messages/${id}/trash`, {
      method: "POST",
    });
    if (!res.ok) throw new GmailApiError(res.status, await res.text());
  }
}

export function base64UrlToBytes(data: string): Uint8Array {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  return new Uint8Array(Buffer.from(b64, "base64"));
}
