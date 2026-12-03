/**
 * Bindings available to the inbound Worker.
 *
 * `DB` is the native D1 binding and `MAIL_STORAGE` is the private R2 bucket.
 * Both are configured in `wrangler.toml`; there is no fallback to the HTTP API
 * here because the Worker always runs next to the data.
 */
export interface EmailWorkerEnv {
  DB: D1Database;
  MAIL_STORAGE: R2Bucket;
  /** `production` or `development`; only used to tag structured logs. */
  ENVIRONMENT?: string;
}
