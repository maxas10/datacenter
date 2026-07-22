/** Throwaway test for MIME parsing, cid rewrite, sanitization, base64url. */
import { parsePayload, renderMessageBody } from "../src/server/parse";
import { base64UrlToBytes, type GmailPart } from "../src/server/google";
import type { AttachmentRow } from "../src/server/db";

function assert(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) process.exitCode = 1;
}

function b64url(s: string): string {
  return Buffer.from(s, "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const html = `<html><body>
  <p>Hello <b>world</b></p>
  <img src="cid:logo123@mail" alt="logo">
  <img src="https://example.com/remote.png" alt="remote">
  <a href="https://example.com/click">link</a>
  <script>alert('xss')</script>
  <img src="x" onerror="alert(1)">
</body></html>`;

const payload: GmailPart = {
  mimeType: "multipart/related",
  headers: [
    { name: "Subject", value: "Test subject" },
    { name: "From", value: "Alice <alice@example.com>" },
    { name: "To", value: "me@example.com" },
    { name: "Date", value: "Mon, 13 Jul 2026 10:00:00 +0000" },
  ],
  parts: [
    { mimeType: "text/plain", body: { data: b64url("Hello world (plain)") } },
    { mimeType: "text/html", body: { data: b64url(html) } },
    {
      mimeType: "image/png",
      filename: "logo.png",
      headers: [
        { name: "Content-ID", value: "<logo123@mail>" },
        { name: "Content-Disposition", value: "inline" },
      ],
      body: { attachmentId: "att-logo", size: 100 },
    },
    {
      mimeType: "application/pdf",
      filename: "report.pdf",
      headers: [{ name: "Content-Disposition", value: 'attachment; filename="report.pdf"' }],
      body: { attachmentId: "att-pdf", size: 2000 },
    },
  ],
};

const parsed = parsePayload(payload);
assert("parse: html body extracted", parsed.html.includes("Hello"));
assert("parse: text body extracted", parsed.text.includes("plain"));
assert("parse: two attachments found", parsed.attachments.length === 2);

const inline = parsed.attachments.find(a => a.isInline);
const file = parsed.attachments.find(a => !a.isInline);
assert("parse: inline image has content-id", inline?.contentId === "logo123@mail");
assert("parse: inline image has attachmentId", inline?.attachmentId === "att-logo");
assert("parse: pdf attachment has filename", file?.filename === "report.pdf");
assert("parse: pdf attachment id", file?.attachmentId === "att-pdf");

const attRows = [
  { id: 10, content_id: "logo123@mail" } as AttachmentRow,
  { id: 11, content_id: null } as AttachmentRow,
];
const rendered = renderMessageBody(1, html, null, attRows);

assert("render: cid rewritten to inline endpoint", rendered.includes("/api/messages/1/inline/10"));
assert("render: no leftover cid: reference", !rendered.includes("cid:logo123"));
assert("render: script tag stripped", !/<script/i.test(rendered));
assert("render: onerror handler stripped", !/onerror/i.test(rendered));
assert("render: remote image preserved", rendered.includes("https://example.com/remote.png"));
assert("render: links open in new tab", rendered.includes('target="_blank"'));
assert("render: links get noopener", rendered.includes("noopener"));

const bytes = new Uint8Array([0, 1, 2, 65, 250, 255]);
const roundtrip = base64UrlToBytes(
  Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
);
assert(
  "base64url: decode roundtrip",
  roundtrip.length === bytes.length && roundtrip.every((v, i) => v === bytes[i]),
);
