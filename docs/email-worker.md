# Cloudflare resources and the email Worker

The Worker owns inbound mail: it resolves the recipient, parses MIME, scores
spam, writes the raw message to R2 and writes metadata to D1.

## 1. Prerequisites

```bash
pnpm install
pnpm add -g wrangler      # or use the workspace's wrangler
wrangler login
```

## 2. Create D1

```bash
wrangler d1 create mail-db
```

Copy the printed `database_id` into **both**:

- `apps/email-worker/wrangler.toml` → `database_id`
- Vercel env → `CLOUDFLARE_D1_DATABASE_ID`

The database name must stay `mail-db` to match the migration scripts.

## 3. Create R2

```bash
wrangler r2 bucket create mail-storage
```

Keep the bucket private. Do not add a public `r2.dev` domain.

## 4. Apply migrations

Migrations are generated from `packages/database/src/schema.ts`:

```bash
pnpm db:generate           # only after schema changes
pnpm db:migrate:local      # local D1 used by `wrangler dev`
pnpm db:migrate:remote     # deployed D1
```

`db:migrate:remote` runs `wrangler d1 migrations apply mail-db --remote` against
`apps/email-worker/wrangler.toml`, so the `database_id` must be correct first.

Verify:

```bash
wrangler d1 execute mail-db --remote --command "select name from sqlite_master where type='table' order by name;"
```

You should see all 25 tables, including `user`, `session`, `account` and
`verification`.

## 5. Bindings

`apps/email-worker/wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "mail-db"
database_id = "<replace>"
migrations_dir = "../../packages/database/migrations"

[[r2_buckets]]
binding = "MAIL_STORAGE"
bucket_name = "mail-storage"

[vars]
ENVIRONMENT = "production"
```

The Worker deliberately has no Maileroo key: inbound storage must not depend on
the sending provider. Outbound mail is sent by the web app.

## 6. Build and deploy

```bash
pnpm --filter email-worker typecheck
pnpm test
pnpm --filter email-worker build     # wrangler deploy --dry-run
pnpm --filter email-worker deploy
```

Then add the catch-all Email Routing rule (`docs/cloudflare-dns.md`, step 3).

## 7. What the Worker does

For every accepted message:

1. Reads the envelope recipient. Unknown addresses are rejected before the
   body is buffered.
2. Reads `message.raw` **once** behind a 25 MiB ceiling.
3. Parses `Authentication-Results` from the raw header bytes. Only the first
   field is considered, and only when its authserv-id is `mx.cloudflare.net`.
4. De-duplicates by normalised Message-ID within the mailbox.
5. Parses MIME with `postal-mime`.
6. Applies the mailbox block/allow lists and the deterministic spam scorer.
7. Uploads the raw MIME, then each accepted attachment, to R2.
8. Writes message, recipients, attachments, and an audit entry in one
   `db.batch()`.
9. On any R2 or D1 failure, deletes the objects it uploaded and throws, so
   Cloudflare retries the delivery instead of accepting lost mail.

Attachment budget: ≤ 20 attachments, ≤ 15 MiB each, ≤ 20 MiB total. Parts over
the budget are skipped and recorded in the audit log, never silently dropped.
Bodies are truncated to 512 KiB for D1; the full message remains downloadable
from R2.

## 8. Logs

The Worker emits one JSON object per line (`level`, `event`, `ts`, ids).
Watch with:

```bash
wrangler tail email-worker --format pretty
```

Look for `inbound.stored`, `inbound.duplicate`, `inbound.attachments_skipped`,
`inbound.parse_failed` and `inbound.store_failed`.

## 9. Local development

```bash
pnpm db:migrate:local
pnpm --filter email-worker dev
```

`wrangler dev` exposes a local email handler; you can also unit-test the
pipeline with the mocks in `apps/email-worker/test/`.

## 10. Worker checklist

- [ ] `database_id` replaced in `wrangler.toml`
- [ ] All migrations applied remotely
- [ ] R2 bucket exists and is private
- [ ] `pnpm --filter email-worker deploy` succeeds
- [ ] Catch-all route points at `email-worker`
- [ ] A test message to a known address appears in the inbox
- [ ] A message to an unknown address is rejected (visible in Worker logs)
- [ ] Raw `.eml` download works from the web app
