/**
 * Server-side configuration.
 *
 * Everything is read lazily: `next build` evaluates route modules without the
 * runtime secrets, so touching `process.env` at import time would break the
 * build. Call `serverEnv()` from request handlers only.
 */

export interface ServerEnv {
  environment: "production" | "development" | "test";
  appUrl: string;
  mailDomain: string;
  cloudflare: {
    accountId: string;
    d1DatabaseId: string;
    d1ApiToken: string;
  };
  r2: {
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string;
  };
  maileroo: {
    apiKey: string;
    webhookSecret: string;
    fromEmail: string;
    fromName: string;
  };
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : fallback;
}

let cached: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cached) return cached;

  const environment = optional("ENVIRONMENT", process.env.NODE_ENV ?? "development");
  const appUrl = optional("NEXT_PUBLIC_APP_URL", "http://localhost:3000").replace(/\/+$/, "");

  cached = {
    environment:
      environment === "production" ? "production" : environment === "test" ? "test" : "development",
    appUrl,
    mailDomain: required("MAIL_DOMAIN").toLowerCase(),
    cloudflare: {
      accountId: required("CLOUDFLARE_ACCOUNT_ID"),
      d1DatabaseId: required("CLOUDFLARE_D1_DATABASE_ID"),
      d1ApiToken: required("CLOUDFLARE_D1_API_TOKEN"),
    },
    r2: {
      accessKeyId: required("R2_ACCESS_KEY_ID"),
      secretAccessKey: required("R2_SECRET_ACCESS_KEY"),
      bucket: optional("R2_BUCKET_NAME", "mail-storage"),
    },
    maileroo: {
      apiKey: required("MAILEROO_API_KEY"),
      webhookSecret: required("MAILEROO_WEBHOOK_SECRET"),
      fromEmail: required("MAILEROO_FROM_EMAIL").toLowerCase(),
      fromName: optional("MAILEROO_FROM_NAME", "SNexMail"),
    },
  };

  return cached;
}

/** Test hook: forget the memoised configuration. */
export function resetServerEnv(): void {
  cached = null;
}
