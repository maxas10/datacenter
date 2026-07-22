# Gmail Archive

A self-hosted web app that **watches** your Gmail, **archives** every message and
attachment into a local SQLite database, and lets you **browse** them in the
browser — with all images (inline and remote) visible and every attachment
downloadable. You can also **delete a message from Gmail** once it's archived.

Everything runs locally on [Bun](https://bun.com). The only external service is
Google's OAuth + Gmail API, which you log into from the web UI.

## Features

- **In-browser login** via Google OAuth2 (no client secret typed into the UI).
- **Watch loop** that polls Gmail on an interval (Gmail History API for
  incremental syncs), plus a manual **Sync now** button.
- **Local storage** in one SQLite file (`data/app.db`), attachment bytes
  included — the archive is fully self-contained and works offline.
- **Full message view** rendered from sanitized HTML inside a locked-down,
  script-free sandboxed iframe:
  - inline `cid:` images are served from the local archive,
  - remote/linked images load and display,
  - every attachment has a download button.
- **In-page attachment previews**: image, video, audio, and PDF attachments
  render fully below the message body (video/audio with a player and seeking
  via HTTP range requests; PDFs in the browser's viewer).
- **Delete from Gmail**, per message or automatically after archiving.
  Defaults to **Trash** (reversible); permanent delete is opt-in.

## Setup

### 1. Install dependencies

```bash
bun install
```

### 2. Create Google OAuth credentials

1. Go to the [Google Cloud Console](https://console.cloud.google.com/), create (or
   pick) a project.
2. **APIs & Services → Library →** enable the **Gmail API**.
3. **APIs & Services → OAuth consent screen:** configure it (External is fine),
   and under **Test users** add the Google account(s) you'll archive. Using the
   app as a test user means Google won't require full app verification for the
   broad mail scope.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID →
   Web application.** Add an **Authorized redirect URI**:
   ```
   http://localhost:3000/auth/google/callback
   ```
5. Copy the **Client ID** and **Client secret**.

> This app requests the full-mail scope (`https://mail.google.com/`) because
> that is what Gmail requires to *permanently delete* a message. It also covers
> reading and trashing. If you only ever want Trash (not permanent delete), you
> can narrow the scope in `src/server/config.ts` to `gmail.modify`.

### 3. Configure the app

```bash
cp .env.example .env
```

Fill in `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and a random `SESSION_SECRET`
(e.g. `openssl rand -hex 32`). Review the deletion settings — see below.

### 4. Run

```bash
bun dev      # development, with hot reload
# or
bun start    # production
```

Open <http://localhost:3000>, click **Sign in with Google**, grant access, then
use **Watch** / **Sync now** to pull messages in.

## How "delete from Gmail" works

Deletion is **destructive**, so the safe option is the default:

| Setting | Meaning |
| --- | --- |
| `DELETE_MODE=trash` (default) | Moves the message to Gmail **Trash** (recoverable ~30 days). |
| `DELETE_MODE=permanent` | **Permanently** deletes it — no recovery. |
| `AUTO_DELETE_AFTER_ARCHIVE=false` (default) | Nothing is removed from Gmail automatically. Use the per-message button. |
| `AUTO_DELETE_AFTER_ARCHIVE=true` | Each message is deleted from Gmail right after it's archived locally. |

The archived copy (message + attachments + images) always stays in the local
database regardless of what happens to the Gmail original. In the UI, each open
message has a **Move to Trash in Gmail** button (and a separate *Delete
permanently* link).

## Architecture

```
src/
  index.ts              Bun.serve entry — wires routes to handlers
  index.html            SPA host page (bundled by Bun)
  App.tsx               React app shell (login / list / reader)
  api.ts, types.ts      Frontend API client + shared types
  format.ts             Date/size formatting helpers
  components/           Login, MessageList, MessageView
  server/
    config.ts           Env-driven configuration
    db.ts               bun:sqlite schema + queries
    session.ts          Signed-cookie sessions + OAuth state
    google.ts           OAuth2 flow + Gmail REST client (plain fetch)
    parse.ts            MIME payload parsing + HTML sanitize/cid-rewrite
    sync.ts             Archive one message; sync/watch controller
    routes.ts           HTTP handlers
data/
  app.db                SQLite archive (git-ignored, created on first run)
```

### Security notes

- Email HTML is sanitized with `sanitize-html` (scripts and event handlers
  stripped), then displayed in an `<iframe sandbox>` with **no** `allow-scripts`
  and **no** `allow-same-origin`, under a strict `Content-Security-Policy`
  (`default-src 'none'`). Remote images are allowed (`img-src *`) because the
  goal is to show them — note that loading remote images can reveal to senders
  that a message was opened (tracking pixels).
- Attachments served for in-page preview get a `Content-Security-Policy:
  sandbox` header (except PDFs, whose viewer requires an unsandboxed context),
  so a malicious HTML/SVG attachment cannot run scripts against the app even if
  navigated to directly.
- OAuth tokens are stored in the local SQLite file. Keep `data/` private.
- Sessions are signed with `SESSION_SECRET`; set a strong value.

## Limitations

- The first sync of an account is capped at `SYNC_MAX_MESSAGES` recent messages
  (default 50) so it doesn't try to download an entire mailbox. Subsequent syncs
  are incremental via the History API and catch everything new.
- Attachment bytes are stored inline in SQLite; very large mailboxes will make a
  large `app.db`.
