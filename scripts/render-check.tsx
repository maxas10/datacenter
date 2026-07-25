/** Throwaway SSR smoke test: verifies the React components render expected UI. */
import { renderToStaticMarkup } from "react-dom/server";
import { ClientLogin } from "../src/components/ClientLogin";
import { Login } from "../src/components/Login";
import { MessageList } from "../src/components/MessageList";
import { MessageView } from "../src/components/MessageView";
import type { MessageSummary } from "../src/types";

function assert(name: string, cond: boolean) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) process.exitCode = 1;
}

// --- Client login gate ---

const clientLogin = renderToStaticMarkup(<ClientLogin onSuccess={() => {}} />);
assert(
  "client login: has a username field",
  /autocomplete="username"/i.test(clientLogin),
);
assert(
  "client login: has a masked password field",
  clientLogin.includes('type="password"'),
);
assert("client login: has a submit button", clientLogin.includes("Sign in"));
assert(
  "client login: leaks nothing about the archive",
  !clientLogin.includes("Sign in with Google") && !clientLogin.includes("/auth/google"),
);

// --- Gmail connect screen (only reachable once signed in) ---

const loginConfigured = renderToStaticMarkup(
  <Login googleConfigured={true} error={null} username="max" onSignOut={() => {}} />,
);
assert("login: shows Sign in with Google", loginConfigured.includes("Sign in with Google"));
assert("login: links to /auth/google", loginConfigured.includes('href="/auth/google"'));
assert("login: shows the signed-in client", loginConfigured.includes("max"));

const loginNotAllowed = renderToStaticMarkup(
  <Login googleConfigured={true} error="email_not_allowed" username="max" onSignOut={() => {}} />,
);
assert(
  "login: explains a rejected non-allowlisted account",
  loginNotAllowed.includes("allowlist") &&
    loginNotAllowed.includes("ALLOWED_GOOGLE_EMAILS"),
);

const loginUnconfigured = renderToStaticMarkup(
  <Login googleConfigured={false} error="not_configured" username={null} onSignOut={() => {}} />,
);
assert(
  "login: shows not-configured notice",
  loginUnconfigured.includes("no Google credentials"),
);
assert(
  "login: shows the error message",
  loginUnconfigured.includes("Google OAuth is not configured"),
);

const sample: MessageSummary = {
  id: 1,
  subject: "Hello world",
  from: "Jane Doe <jane@example.com>",
  to: "me@example.com",
  date: "Mon, 13 Jul 2026 10:00:00 +0000",
  internalDate: Date.now(),
  snippet: "This is a snippet",
  labels: ["INBOX"],
  attachmentCount: 2,
  deletedFromGmail: false,
  deleteMode: null,
};
const list = renderToStaticMarkup(
  <MessageList
    messages={[sample]}
    total={1}
    selectedId={null}
    loading={false}
    query=""
    onQueryChange={() => {}}
    onSelect={() => {}}
    onLoadMore={() => {}}
  />,
);
assert("list: shows sender display name", list.includes("Jane Doe"));
assert("list: shows subject", list.includes("Hello world"));
assert("list: shows attachment badge", list.includes("📎"));

const emptyView = renderToStaticMarkup(
  <MessageView detail={null} loading={false} defaultDeleteMode="trash" onDelete={async () => {}} />,
);
assert("view: empty state prompt", emptyView.includes("Select a message"));

const filledView = renderToStaticMarkup(
  <MessageView
    detail={{
      message: {
        id: 1,
        subject: "Hello world",
        from: "Jane Doe <jane@example.com>",
        to: "me@example.com",
        cc: null,
        date: sample.date,
        internalDate: sample.internalDate,
        snippet: sample.snippet,
        labels: [],
        hasHtml: true,
        deletedFromGmail: false,
        deleteMode: null,
      },
      attachments: [
        {
          id: 5,
          filename: "report.pdf",
          mimeType: "application/pdf",
          isInline: false,
          size: 12345,
          downloadUrl: "/api/messages/1/attachments/5",
          previewUrl: "/api/messages/1/inline/5",
        },
        {
          id: 6,
          filename: "photo.jpg",
          mimeType: "image/jpeg",
          isInline: false,
          size: 54321,
          downloadUrl: "/api/messages/1/attachments/6",
          previewUrl: "/api/messages/1/inline/6",
        },
        {
          id: 7,
          filename: "clip.mp4",
          mimeType: "video/mp4",
          isInline: false,
          size: 99999,
          downloadUrl: "/api/messages/1/attachments/7",
          previewUrl: "/api/messages/1/inline/7",
        },
        {
          id: 8,
          filename: "notes.zip",
          mimeType: "application/zip",
          isInline: false,
          size: 1000,
          downloadUrl: "/api/messages/1/attachments/8",
          previewUrl: "/api/messages/1/inline/8",
        },
      ],
    }}
    loading={false}
    defaultDeleteMode="trash"
    onDelete={async () => {}}
  />,
);
assert("view: renders subject", filledView.includes("Hello world"));
assert("view: renders downloadable attachment", filledView.includes("report.pdf"));
assert(
  "view: attachment download link",
  filledView.includes('href="/api/messages/1/attachments/5"'),
);
assert("view: has Trash button", filledView.includes("Move to Trash in Gmail"));
assert(
  "view: body iframe points at body endpoint",
  filledView.includes('src="/api/messages/1/body"'),
);
assert(
  "view: iframe is sandboxed without scripts",
  filledView.includes('sandbox="allow-popups allow-popups-to-escape-sandbox"'),
);
assert(
  "view: image attachment fully rendered inline",
  filledView.includes('<img src="/api/messages/1/inline/6"'),
);
assert(
  "view: video attachment rendered with player",
  filledView.includes('<video src="/api/messages/1/inline/7"') &&
    filledView.includes("controls"),
);
assert(
  "view: pdf attachment rendered in frame",
  filledView.includes('src="/api/messages/1/inline/5"'),
);
assert(
  "view: non-media attachment gets no preview element",
  !filledView.includes('src="/api/messages/1/inline/8"'),
);
assert(
  "view: previews keep download links",
  filledView.includes('href="/api/messages/1/attachments/6"'),
);
