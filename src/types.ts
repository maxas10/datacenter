export interface MessageSummary {
  id: number;
  subject: string | null;
  from: string | null;
  to: string | null;
  date: string | null;
  internalDate: number | null;
  snippet: string | null;
  labels: string[];
  attachmentCount: number;
  deletedFromGmail: boolean;
  deleteMode: string | null;
}

export interface Attachment {
  id: number;
  filename: string | null;
  mimeType: string | null;
  isInline: boolean;
  size: number | null;
  downloadUrl: string;
  previewUrl: string;
}

export interface MessageDetail {
  message: {
    id: number;
    subject: string | null;
    from: string | null;
    to: string | null;
    cc: string | null;
    date: string | null;
    internalDate: number | null;
    snippet: string | null;
    labels: string[];
    hasHtml: boolean;
    deletedFromGmail: boolean;
    deleteMode: string | null;
  };
  attachments: Attachment[];
}

export interface SyncResult {
  added: number;
  autoDeleted: number;
  errors: string[];
}

export interface WatchStatus {
  running: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  lastResult: SyncResult | null;
  lastError: string | null;
  intervalSeconds: number;
  autoDeleteAfterArchive: boolean;
  deleteMode: "trash" | "permanent";
}

export interface MeResponse {
  /** The signed-in client (the login gate). Null means "not signed in". */
  user: { username: string } | null;
  /** The Gmail account attached to this session, once OAuth has completed. */
  account: { email: string } | null;
  googleConfigured: boolean;
}
