# Gmail Archive

A self-hosted web app that **watches** your Gmail, **archives** every message and
attachment into a local SQLite database, and lets you **browse** them in the
browser — with all images (inline and remote) visible and every attachment
downloadable. You can also **delete a message from Gmail** once it's archived.

Everything runs locally on [Bun](https://bun.com). The only external service is
Google's OAuth + Gmail API, which you log into from the web UI.

It can run purely on your machine, or be published at a domain of your own
(see [Deploying to a domain](#deploying-to-a-domain)) behind a client login.

## Features

- **Client login** — a username/password gate in front of the entire app, with
  Argon2id hashing and revocable server-side sessions. Nothing (not even the
  Google sign-in button) is reachable until you are past it.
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

### 4. Create a client login

Nobody can reach the app without one:

```bash
bun scripts/user.ts add max
```

Leave the password off and a strong one is generated and printed once — it is
stored only as an Argon2id hash, so it can be reset but never recovered.

```bash
bun scripts/user.ts add <username> [password]   # create
bun scripts/user.ts passwd <username>           # reset (signs that user out)
bun scripts/user.ts list                        # who exists, last login
bun scripts/user.ts logout <username>           # revoke their sessions
bun scripts/user.ts remove <username>           # delete
```

### 5. Run

```bash
bun dev      # development, with hot reload
# or
bun start    # production
```

Open <http://localhost:3000>, sign in with your client login, then click
**Sign in with Google**, grant access, and use **Watch** / **Sync now** to pull
messages in.

## Deploying to a domain

The reference deployment publishes the archive at `https://mail.mseung.dev`
from a machine at home, using a **Cloudflare Tunnel**. The tunnel dials *out* to
Cloudflare, which means no port forwarding, no static IP, no firewall holes, and
your home IP is never exposed in DNS. TLS terminates at Cloudflare.

```
browser ──https──> Cloudflare edge ──tunnel──> cloudflared ──http──> app:3000
                                                        (this machine)
```

### 1. Point the config at the public origin

In `.env`:

```ini
PUBLIC_URL=https://mail.mseung.dev
ALLOWED_GOOGLE_EMAILS=you@gmail.com
SESSION_SECRET=<32+ random bytes, hex>
```

`PUBLIC_URL` switches on public-deployment mode: session cookies gain `Secure`,
`CF-Connecting-IP` is trusted for login rate limiting, and the OAuth redirect
URI is derived from it. **The server refuses to start** if that mode is on while
`SESSION_SECRET` is weak/missing, `ALLOWED_GOOGLE_EMAILS` is empty, or the URL
is not `https://` — a misconfigured public archive is worse than one that
doesn't boot.

### 2. Update the Google OAuth client

In Google Cloud Console → Credentials → your OAuth client, add the production
redirect URI (keep the localhost one if you still develop locally):

```
https://mail.mseung.dev/auth/google/callback
```

### 3. Create the tunnel

In the [Cloudflare Zero Trust dashboard](https://one.dash.cloudflare.com/) →
**Networks → Tunnels → Create a tunnel → Cloudflared**:

1. Name it (e.g. `datacenter`) and copy the **tunnel token**.
2. Add a **public hostname**:
   - Subdomain `mail`, domain `mseung.dev`
   - Service **HTTP** → `app:3000`  ← the compose service name, not localhost

   Cloudflare creates the `mail.mseung.dev` DNS record for you. The apex
   `mseung.dev` is untouched.
3. Put the token in `.env`:

   ```ini
   CLOUDFLARE_TUNNEL_TOKEN=<paste>
   ```

A token-based tunnel is configured from the dashboard, so the server never needs
an interactive `cloudflared login`.

### 4. Start it

```bash
docker compose up -d --build
```

Two containers come up with `restart: unless-stopped`, so the archive returns
automatically after a reboot or crash (as long as Docker Desktop is set to start
with Windows). The app publishes only to `127.0.0.1:3000` — the tunnel reaches
it over the compose network, so nothing is exposed on your LAN.

```bash
docker compose logs -f              # follow both containers
docker compose ps                   # health status
docker compose exec app bun scripts/user.ts add alice   # add a client login
docker compose down                 # stop
```

Your existing `data/app.db` is mounted straight in, so nothing needs migrating.

### Hardening worth adding

The client login is the only thing between the internet and a mailbox archive.
Consider putting **Cloudflare Access** (Zero Trust → Access → Applications) in
front of `mail.mseung.dev` as well, so requests are authenticated at the edge
and never reach your machine unless they pass. It also gives you an audit log.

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
  components/           ClientLogin, Login, MessageList, MessageView
  server/
    config.ts           Env-driven configuration + public-deploy safety checks
    db.ts               bun:sqlite schema + queries
    users.ts            Client logins: hashing, sessions, login throttling
    session.ts          Session/OAuth-state cookies
    google.ts           OAuth2 flow + Gmail REST client (plain fetch)
    parse.ts            MIME payload parsing + HTML sanitize/cid-rewrite
    sync.ts             Archive one message; sync/watch controller
    routes.ts           HTTP handlers + the `gate()` auth wrapper
scripts/
  user.ts               Client login management CLI
data/
  app.db                SQLite archive (git-ignored, created on first run)
Dockerfile              Production image (oven/bun)
docker-compose.yml      app + cloudflared, restart: unless-stopped
```

### Authentication

Two independent layers, in order:

1. **Client login** (`uid` cookie) — who may use this server at all. The cookie
   holds an opaque 256-bit token; only its SHA-256 is stored in `user_sessions`,
   so a stolen database yields no live sessions, and sign-out/password-change
   revoke immediately. Every route except `/api/auth/login` and `/api/me` is
   wrapped in `gate()`.
2. **Google account** (`sid` cookie) — which mailbox this session archives.
   Restricted by `ALLOWED_GOOGLE_EMAILS`.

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
- Client passwords are hashed with **Argon2id** (via `Bun.password`), never
  stored or logged in plaintext. Failed sign-ins are rate limited per
  username+IP with an exponential lockout, and an unknown username costs the
  same time as a wrong password so the response cannot be used to enumerate
  users.
- State-changing requests are protected by `SameSite=Lax` cookies plus an
  `Origin` check.
- **Note:** the archive contains full message bodies, attachments, and Google
  refresh tokens. Anyone who gets past the client login gets all of it. Use a
  long, unique password per client, and prefer adding Cloudflare Access on top.

## Limitations

- The first sync of an account is capped at `SYNC_MAX_MESSAGES` recent messages
  (default 50) so it doesn't try to download an entire mailbox. Subsequent syncs
  are incremental via the History API and catch everything new.
- Attachment bytes are stored inline in SQLite; very large mailboxes will make a
  large `app.db`.
