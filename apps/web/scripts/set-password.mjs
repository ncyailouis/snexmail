#!/usr/bin/env node
/**
 * Administrator password reset without a session (break-glass recovery).
 *
 *   pnpm --filter web set-password -- \
 *     --email admin@example.com --password 'new-strong-password'
 *
 * Updates the credential row and revokes all sessions for the user.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { hashPassword, verifyPassword } from "./password.mjs";

for (const candidate of [
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(process.cwd(), ".env.local"),
  path.resolve(process.cwd(), ".env"),
]) {
  if (existsSync(candidate)) {
    loadEnvFile(candidate);
    break;
  }
}

const args = process.argv.slice(2);
function value(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const email = (value("email") ?? "").trim().toLowerCase();
const password = value("password") ?? "";

if (!email || !password) {
  console.error("Usage: set-password --email <email> --password <password>");
  process.exit(1);
}
if (
  password.length < 10 ||
  password.length > 200 ||
  !/[a-z]/.test(password) ||
  !/[A-Z]/.test(password) ||
  !/[0-9]/.test(password)
) {
  console.error("Password must be 10-200 characters and include upper/lower case and a number.");
  process.exit(1);
}

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
const token = process.env.CLOUDFLARE_D1_API_TOKEN;
if (!accountId || !databaseId || !token) {
  console.error("Missing Cloudflare D1 configuration.");
  process.exit(1);
}

async function query(statements) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/raw`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ batch: statements }),
    },
  );
  const body = await response.json();
  if (!response.ok || body.success !== true) {
    throw new Error(JSON.stringify(body.errors ?? body));
  }
  return body.result ?? [];
}

const users = await query([
  { sql: "select id from user where email = ? limit 1", params: [email] },
]);
const userId = users[0]?.results?.rows?.[0]?.[0];
if (!userId) {
  console.error(`No account found for ${email}.`);
  process.exit(1);
}

const hash = await hashPassword(password);
if (!(await verifyPassword(hash, password))) {
  throw new Error("Password hash self-check failed.");
}
const now = Date.now();

const credentials = await query([
  {
    sql: "select id from account where user_id = ? and provider_id = 'credential' limit 1",
    params: [userId],
  },
]);
const credentialId = credentials[0]?.results?.rows?.[0]?.[0];

const statements = credentialId
  ? [
      {
        sql: "update account set password = ?, updated_at = ? where id = ?",
        params: [hash, now, credentialId],
      },
    ]
  : [
      {
        sql: `insert into account
          (id, account_id, provider_id, user_id, password, created_at, updated_at)
          values (?, ?, 'credential', ?, ?, ?, ?)`,
        params: [randomUUID(), userId, userId, hash, now, now],
      },
    ];

statements.push({ sql: "delete from session where user_id = ?", params: [userId] });
await query(statements);

console.log(`Password updated for ${email}; all sessions revoked.`);
