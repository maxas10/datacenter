import { serve } from "bun";
import index from "./index.html";
import { config, googleConfigured } from "./server/config";
import {
  attachmentHandler,
  authCallback,
  authStart,
  deleteMessageHandler,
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

const server = serve({
  port: config.port,
  // Attachments can be large; allow generous request/response sizes.
  maxRequestBodySize: 1024 * 1024 * 64,
  routes: {
    // --- Auth (browser navigations) ---
    "/auth/google": { GET: authStart },
    "/auth/google/callback": { GET: authCallback },

    // --- JSON API ---
    "/api/me": { GET: me },
    "/api/logout": { POST: logout },
    "/api/messages": { GET: listMessagesHandler },
    "/api/messages/:id": { GET: getMessageHandler },
    "/api/messages/:id/body": { GET: messageBodyHandler },
    "/api/messages/:id/inline/:attId": { GET: inlineHandler },
    "/api/messages/:id/attachments/:attId": { GET: attachmentHandler },
    "/api/messages/:id/delete": { POST: deleteMessageHandler },
    "/api/sync": { POST: syncHandler },
    "/api/watch": { GET: watchGet, POST: watchPost },

    // Serve the React SPA for everything else.
    "/*": index,
  },

  development: process.env.NODE_ENV !== "production" && {
    hmr: true,
    console: true,
  },
});

console.log(`🚀 Gmail archiver running at ${server.url}`);
if (!googleConfigured()) {
  console.warn(
    "⚠️  GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set — copy .env.example " +
      "to .env and fill them in before logging in. See README.md.",
  );
}
