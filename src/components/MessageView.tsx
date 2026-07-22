import { useState } from "react";
import { formatBytes, formatDateTime } from "../format";
import type { Attachment, MessageDetail } from "../types";

interface MessageViewProps {
  detail: MessageDetail | null;
  loading: boolean;
  defaultDeleteMode: "trash" | "permanent";
  onDelete: (id: number, mode: "trash" | "permanent") => Promise<void>;
}

type PreviewKind = "image" | "video" | "audio" | "pdf";

function previewKind(mime: string | null): PreviewKind | null {
  if (!mime) return null;
  const m = mime.toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf") return "pdf";
  return null;
}

export function MessageView({
  detail,
  loading,
  defaultDeleteMode,
  onDelete,
}: MessageViewProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (loading) {
    return <Centered>Loading message…</Centered>;
  }
  if (!detail) {
    return <Centered>Select a message to read it.</Centered>;
  }

  const { message, attachments } = detail;
  const files = attachments.filter(a => !a.isInline || a.filename);
  const previews = attachments.filter(a => previewKind(a.mimeType) !== null);

  const remove = async (mode: "trash" | "permanent") => {
    const verb = mode === "permanent" ? "permanently delete" : "move to Trash";
    if (!confirm(`Are you sure you want to ${verb} this message in Gmail?`)) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(message.id, mode);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-slate-50">
      <div className="border-b border-slate-200 bg-white px-6 py-4 shrink-0">
        <h2 className="text-lg font-semibold text-slate-900 break-words">
          {message.subject || "(no subject)"}
        </h2>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <Field label="From" value={message.from} />
          <Field label="To" value={message.to} />
          {message.cc && <Field label="Cc" value={message.cc} />}
          <Field
            label="Date"
            value={formatDateTime(message.internalDate, message.date)}
          />
        </dl>

        {files.length > 0 && (
          <div className="mt-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Attachments
            </div>
            <div className="mt-1 flex flex-wrap gap-2">
              {files.map(a => (
                <a
                  key={a.id}
                  href={a.downloadUrl}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
                >
                  <span>📎</span>
                  <span className="truncate max-w-[16rem]">
                    {a.filename || a.mimeType || `attachment ${a.id}`}
                  </span>
                  {a.size ? (
                    <span className="text-xs text-slate-400">{formatBytes(a.size)}</span>
                  ) : null}
                </a>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {message.deletedFromGmail ? (
            <span className="inline-flex items-center gap-2 rounded-lg bg-slate-100 border border-slate-200 px-3 py-1.5 text-sm text-slate-500">
              ✓ {message.deleteMode === "permanent" ? "Permanently deleted" : "Moved to Trash"}{" "}
              in Gmail
            </span>
          ) : (
            <>
              <button
                onClick={() => remove(defaultDeleteMode)}
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-3 py-1.5 disabled:opacity-50"
              >
                🗑 {defaultDeleteMode === "permanent" ? "Delete from Gmail" : "Move to Trash in Gmail"}
              </button>
              {defaultDeleteMode !== "permanent" && (
                <button
                  onClick={() => remove("permanent")}
                  disabled={busy}
                  className="text-sm text-red-600 hover:underline disabled:opacity-50"
                >
                  Delete permanently
                </button>
              )}
            </>
          )}
          <span className="text-xs text-slate-400">
            The archived copy stays here regardless.
          </span>
        </div>

        {error && (
          <div className="mt-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">
            {error}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {/* Email body is rendered in a locked-down, script-free sandboxed frame. */}
        <iframe
          key={message.id}
          title="Message body"
          src={`/api/messages/${message.id}/body`}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          className="block w-full bg-white"
          style={{ height: previews.length > 0 ? "60vh" : "100%" }}
        />

        {previews.length > 0 && (
          <div className="border-t border-slate-200 px-6 py-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Attachment previews
            </div>
            <div className="mt-3 flex flex-col gap-6 pb-6">
              {previews.map(a => (
                <MediaPreview key={a.id} attachment={a} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MediaPreview({ attachment }: { attachment: Attachment }) {
  const kind = previewKind(attachment.mimeType)!;
  const name = attachment.filename || attachment.mimeType || `attachment ${attachment.id}`;

  return (
    <figure className="m-0">
      <figcaption className="mb-2 flex items-center gap-3 text-sm">
        <span className="font-medium text-slate-700 truncate">{name}</span>
        {attachment.size ? (
          <span className="text-xs text-slate-400">{formatBytes(attachment.size)}</span>
        ) : null}
        <a href={attachment.downloadUrl} className="text-xs text-blue-600 hover:underline">
          Download
        </a>
      </figcaption>

      {kind === "image" && (
        <img
          src={attachment.previewUrl}
          alt={name}
          loading="lazy"
          className="max-w-full h-auto rounded-lg border border-slate-200 bg-white"
        />
      )}
      {kind === "video" && (
        <video
          src={attachment.previewUrl}
          controls
          preload="metadata"
          className="w-full max-h-[70vh] rounded-lg border border-slate-200 bg-black"
        />
      )}
      {kind === "audio" && (
        <audio src={attachment.previewUrl} controls preload="metadata" className="w-full" />
      )}
      {kind === "pdf" && (
        <iframe
          src={attachment.previewUrl}
          title={name}
          className="w-full h-[75vh] rounded-lg border border-slate-200 bg-white"
        />
      )}
    </figure>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <>
      <dt className="text-slate-400">{label}</dt>
      <dd className="text-slate-700 break-words">{value}</dd>
    </>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-full grid place-items-center text-slate-400 text-sm bg-slate-50">
      {children}
    </div>
  );
}
