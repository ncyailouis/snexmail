#!/usr/bin/env node
/**
 * Bootstrap / recovery utility for this private deployment.
 *
 * There is no public registration. Use this script to create the first
 * administrator (or to recover access) directly against D1.
 *
 *   pnpm --filter web create-user -- \
 *     --email admin@example.com --password '...' --name "Admin" --role admin
 *
 * It writes a Better Auth-compatible user + credential account using the same
 * scrypt hash format the sign-in endpoint verifies.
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
const name = (value("name") ?? "").trim();
const role = value("role") === "admin" ? "admin" : "user";

if (!email || !password || !name) {
  console.error("Usage: create-user --email <email> --password <password> --name <name> [--role admin]");
  process.exit(1);
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("Invalid email address.");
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
  console.error("Missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_D1_DATABASE_ID / CLOUDFLARE_D1_API_TOKEN.");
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

const existing = await query([
  { sql: "select id from user where email = ? limit 1", params: [email] },
]);
const rows = existing[0]?.results?.rows ?? [];
if (rows.length > 0) {
  console.error(`An account already exists for ${email}.`);
  process.exit(1);
}

const userId = randomUUID();
const credentialId = randomUUID();
const hash = await hashPassword(password);
if (!(await verifyPassword(hash, password))) {
  throw new Error("Password hash self-check failed.");
}
const now = Date.now();

await query([
  {
    sql: `insert into user
      (id, name, email, email_verified, image, role, banned, created_at, updated_at)
      values (?, ?, ?, 1, null, ?, 0, ?, ?)`,
    params: [userId, name, email, role, now, now],
  },
  {
    sql: `insert into account
      (id, account_id, provider_id, user_id, password, created_at, updated_at)
      values (?, ?, 'credential', ?, ?, ?, ?)`,
    params: [credentialId, userId, userId, hash, now, now],
  },
]);

console.log(`Created ${email} (${role}) with id ${userId}`);
