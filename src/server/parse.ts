/**
 * Parsing of Gmail's MIME payload tree and safe rendering of message HTML.
 */

import sanitizeHtml from "sanitize-html";
import { base64UrlToBytes, type GmailHeader, type GmailPart } from "./google";
import type { AttachmentRow } from "./db";

export interface ParsedAttachment {
  attachmentId?: string;
  filename?: string;
  mimeType: string;
  /** Content-ID with angle brackets stripped, for matching `cid:` refs. */
  contentId?: string;
  isInline: boolean;
  size?: number;
  /** Present when the bytes were inlined in the payload (small parts). */
  inlineData?: Uint8Array;
}

export interface ParsedMessage {
  html: string;
  text: string;
  attachments: ParsedAttachment[];
}

function getHeader(headers: GmailHeader[] | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  return headers.find(h => h.name.toLowerCase() === lower)?.value;
}

function decodeText(data: string): string {
  return Buffer.from(base64UrlToBytes(data)).toString("utf-8");
}

function normalizeContentId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return raw.trim().replace(/^<|>$/g, "").trim() || undefined;
}

/** Recursively walk the payload, collecting body text and attachments. */
export function parsePayload(payload: GmailPart | undefined): ParsedMessage {
  const acc: ParsedMessage = { html: "", text: "", attachments: [] };
  if (payload) walk(payload, acc);
  return acc;
}

function walk(part: GmailPart, acc: ParsedMessage): void {
  const mime = (part.mimeType ?? "").toLowerCase();
  const filename = part.filename ?? "";
  const disposition = getHeader(part.headers, "content-disposition") ?? "";
  const contentId = normalizeContentId(getHeader(part.headers, "content-id"));
  const body = part.body ?? {};
  const isInline = /inline/i.test(disposition) || Boolean(contentId);
  const isAttachmentLike = Boolean(filename) || Boolean(body.attachmentId) || isInline;

  if (part.parts && part.parts.length > 0) {
    for (const child of part.parts) walk(child, acc);
    return;
  }

  if (!isAttachmentLike && mime === "text/html" && body.data) {
    acc.html += decodeText(body.data);
    return;
  }
  if (!isAttachmentLike && mime === "text/plain" && body.data) {
    acc.text += decodeText(body.data);
    return;
  }

  if (body.attachmentId || body.data) {
    acc.attachments.push({
      attachmentId: body.attachmentId,
      filename: filename || undefined,
      mimeType: mime || "application/octet-stream",
      contentId,
      isInline,
      size: body.size,
      inlineData: body.data ? base64UrlToBytes(body.data) : undefined,
    });
  }
}

/** Extract common headers into flat fields for storage/display. */
export function extractHeaders(payload: GmailPart | undefined) {
  const h = payload?.headers;
  return {
    subject: getHeader(h, "subject") ?? "",
    from: getHeader(h, "from") ?? "",
    to: getHeader(h, "to") ?? "",
    cc: getHeader(h, "cc") ?? "",
    date: getHeader(h, "date") ?? "",
  };
}

const SANITIZE_OPTS: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    "img",
    "style",
    "center",
    "font",
    "u",
    "s",
    "strike",
    "map",
    "area",
    "col",
    "colgroup",
  ],
  allowedAttributes: {
    "*": [
      "style",
      "class",
      "id",
      "align",
      "valign",
      "width",
      "height",
      "bgcolor",
      "color",
      "dir",
      "colspan",
      "rowspan",
      "cellpadding",
      "cellspacing",
      "border",
    ],
    a: ["href", "name", "target", "rel"],
    img: ["src", "alt", "title", "width", "height", "style"],
    font: ["color", "face", "size"],
  },
  // Keep relative URLs (our inline-image endpoints) plus remote http(s) images.
  allowedSchemes: ["http", "https", "mailto", "tel", "data"],
  allowedSchemesByTag: { img: ["http", "https", "data"] },
  allowProtocolRelative: true,
  // `style` tags carry only CSS (no script); allow their content through.
  allowVulnerableTags: true,
  transformTags: {
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, target: "_blank", rel: "noopener noreferrer" },
    }),
  },
};

/**
 * Rewrite `cid:` references to local inline-image endpoints, then sanitize.
 * Returns a full standalone HTML document intended to be shown in a sandboxed
 * iframe (see the Content-Security-Policy set by the route).
 */
export function renderMessageBody(
  messageId: number,
  bodyHtml: string | null,
  bodyText: string | null,
  attachments: AttachmentRow[],
): string {
  const cidToUrl = new Map<string, string>();
  for (const att of attachments) {
    if (att.content_id) {
      cidToUrl.set(att.content_id, `/api/messages/${messageId}/inline/${att.id}`);
    }
  }

  let source: string;
  if (bodyHtml && bodyHtml.trim()) {
    source = bodyHtml.replace(/cid:([^"')\s>]+)/gi, (whole, ref: string) => {
      const key = normalizeContentId(decodeURIComponent(ref));
      const url = key ? cidToUrl.get(key) : undefined;
      return url ?? whole;
    });
  } else {
    source = `<pre style="white-space:pre-wrap;word-wrap:break-word;font-family:inherit">${escapeHtml(
      bodyText ?? "",
    )}</pre>`;
  }

  const clean = sanitizeHtml(source, SANITIZE_OPTS);

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <base target="_blank" />
    <style>
      html, body { margin: 0; }
      body { padding: 16px; font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #111; background: #fff; overflow-wrap: anywhere; }
      img { max-width: 100%; height: auto; }
      table { max-width: 100%; }
    </style>
  </head>
  <body>${clean}</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
