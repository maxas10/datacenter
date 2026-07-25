#!/usr/bin/env bun
/**
 * Manage client logins.
 *
 *   bun scripts/user.ts add <username> [password]
 *   bun scripts/user.ts passwd <username> [password]
 *   bun scripts/user.ts list
 *   bun scripts/user.ts remove <username>
 *   bun scripts/user.ts logout <username>     # revoke that user's sessions
 *
 * Omit the password and one is generated for you (recommended — it avoids the
 * password ending up in your shell history).
 */

import { randomBytes } from "node:crypto";
import {
  deleteUser,
  getUserByUsername,
  listUsers,
  type UserRow,
} from "../src/server/db";
import { changePassword, createUser, revokeAllSessions } from "../src/server/users";

function generatePassword(): string {
  // 24 base64url chars ≈ 144 bits; unambiguous enough to read aloud once.
  return randomBytes(18).toString("base64url");
}

function fmtDate(ms: number | null): string {
  return ms ? new Date(ms).toISOString().replace("T", " ").slice(0, 19) : "never";
}

function requireUser(username: string): UserRow {
  const user = getUserByUsername(username);
  if (!user) {
    console.error(`No such user: ${username}`);
    process.exit(1);
  }
  return user;
}

function usage(): never {
  console.log(
    [
      "Manage client logins for the Gmail archive.",
      "",
      "  bun scripts/user.ts add <username> [password]",
      "  bun scripts/user.ts passwd <username> [password]",
      "  bun scripts/user.ts list",
      "  bun scripts/user.ts remove <username>",
      "  bun scripts/user.ts logout <username>",
      "",
      "Leave [password] out to have a strong one generated.",
    ].join("\n"),
  );
  process.exit(1);
}

const [command, username, password] = process.argv.slice(2);

switch (command) {
  case "add": {
    if (!username) usage();
    const pass = password || generatePassword();
    try {
      const user = await createUser(username, pass);
      console.log(`✅ Created client login "${user.username}".`);
      if (!password) {
        console.log(`\n   password: ${pass}\n`);
        console.log("   Save it now — it is not recoverable, only resettable.");
      }
    } catch (err) {
      console.error(`❌ ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
    break;
  }

  case "passwd": {
    if (!username) usage();
    const user = requireUser(username);
    const pass = password || generatePassword();
    try {
      await changePassword(user, pass);
      console.log(`✅ Password updated for "${user.username}".`);
      console.log("   All existing sessions for this user were signed out.");
      if (!password) console.log(`\n   password: ${pass}\n`);
    } catch (err) {
      console.error(`❌ ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
    break;
  }

  case "list": {
    const users = listUsers();
    if (users.length === 0) {
      console.log("No client logins yet. Create one with: bun scripts/user.ts add <username>");
      break;
    }
    console.log("username                          created              last login");
    console.log("-".repeat(74));
    for (const u of users) {
      console.log(
        `${u.username.padEnd(33)} ${fmtDate(u.created_at)}  ${fmtDate(u.last_login_at)}`,
      );
    }
    break;
  }

  case "remove": {
    if (!username) usage();
    const user = requireUser(username);
    deleteUser(user.id); // sessions cascade
    console.log(`✅ Removed client login "${user.username}" and signed out its sessions.`);
    break;
  }

  case "logout": {
    if (!username) usage();
    const user = requireUser(username);
    revokeAllSessions(user.id);
    console.log(`✅ Signed out every session for "${user.username}".`);
    break;
  }

  default:
    usage();
}
