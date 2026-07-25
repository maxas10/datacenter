import { serve } from "bun";
import index from "./index.html";
import { config, googleConfigured, publicDeploymentProblems } from "./server/config";
import {
  attachmentHandler,
  authCallback,
  authStart,
  clientLogin,
  clientLogout,
  deleteMessageHandler,
  gate,
  getMessageHandler,
  inlineHandler,
  listMessagesHandler,
  logout,
  me,
  messageBodyHandler,
  syncHandler,
  watchGet,
  watchPost,
} from "./server/routes";
import { hasUsers } from "./server/users";

// Refuse to start an internet-facing server with unsafe settings rather than
// quietly exposing the archive.
const problems = publicDeploymentProblems();
if (problems.length > 0) {
  console.error("\n❌ Refusing to start: PUBLIC_URL is set but the configuration is unsafe.\n");
  for (const p of problems) console.error(`   • ${p}`);
  console.error("\nFix these in .env, or unset PUBLIC_URL to run locally only.\n");
  process.exit(1);
}

const server = serve({
  port: config.port,
  // Attachments can be large; allow generous request/response sizes.
  maxRequestBodySize: 1024 * 1024 * 64,
  routes: {
    // --- Client login (the public gate; these are the only open endpoints) ---
    "/api/auth/login": { POST: clientLogin },
    "/api/auth/logout": { POST: clientLogout },
    // Safe pre-login: reports whether anyone is signed in, nothing more.
    "/api/me": { GET: me },

    // --- Gmail OAuth (browser navigations, behind the client login) ---
    "/auth/google": { GET: gate(authStart, "redirect") },
    "/auth/google/callback": { GET: gate(authCallback, "redirect") },

    // --- JSON API (behind the client login) ---
    "/api/logout": { POST: gate(logout) },
    "/api/messages": { GET: gate(listMessagesHandler) },
    "/api/messages/:id": { GET: gate(getMessageHandler) },
    "/api/messages/:id/body": { GET: gate(messageBodyHandler) },
    "/api/messages/:id/inline/:attId": { GET: gate(inlineHandler) },
    "/api/messages/:id/attachments/:attId": { GET: gate(attachmentHandler) },
    "/api/messages/:id/delete": { POST: gate(deleteMessageHandler) },
    "/api/sync": { POST: gate(syncHandler) },
    "/api/watch": { GET: gate(watchGet), POST: gate(watchPost) },

    // Serve the React SPA for everything else. The shell carries no archive
    // data — it renders the login form and then asks /api/me what to show.
    "/*": index,
  },

  development: process.env.NODE_ENV !== "production" && {
    hmr: true,
    console: true,
  },
});

console.log(`🚀 Gmail archiver listening on ${server.url}`);
if (config.publicUrl) {
  console.log(`🌐 Public URL: ${config.publicUrl}`);
}

if (!googleConfigured()) {
  console.warn(
    "⚠️  GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set — copy .env.example " +
      "to .env and fill them in before logging in. See README.md.",
  );
}
if (!hasUsers()) {
  console.warn(
    "⚠️  No client logins exist yet, so nobody can sign in. Create one with:\n" +
      "      bun scripts/user.ts add <username>",
  );
}
if (!config.publicUrl) {
  console.log(`ℹ️  Local-only mode. Set PUBLIC_URL to deploy behind a domain.`);
} else if (config.allowedGoogleEmails.length > 0) {
  console.log(`🔒 Gmail allowlist: ${config.allowedGoogleEmails.join(", ")}`);
}
