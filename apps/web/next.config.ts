import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import path from "node:path";
import type { NextConfig } from "next";

/**
 * Next loads `.env*` from its own project directory (`apps/web`). This repo
 * keeps one environment file at the workspace root so the web app and Wrangler
 * can share it, so load that file explicitly before Next builds its config.
 *
 * `loadEnvFile` never overrides variables that are already set, which keeps
 * Vercel project settings (and an `apps/web/.env.local` override) authoritative.
 */
const envCandidates = [
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(process.cwd(), ".env"),
];
for (const candidate of envCandidates) {
  if (existsSync(candidate)) {
    loadEnvFile(candidate);
    break;
  }
}
// No root .env: environments come from the process (Vercel/CI) instead.

/**
 * The workspace packages ship TypeScript source rather than a build output, so
 * Next must transpile them. Everything else uses the default App Router setup.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@mail/shared", "@mail/database"],
};

export default nextConfig;
