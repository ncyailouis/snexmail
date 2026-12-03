# SNexMail

A private, serverless, multi-mailbox webmail platform for a domain you own.
Cloudflare receives mail, a Cloudflare Worker stores it, Vercel serves the
Next.js app, D1 holds metadata, R2 holds message bodies and attachments, and
Maileroo delivers outbound mail.

> Status: feature-complete and verified by typecheck, lint and unit tests.
> Production readiness still requires the manual DNS/dashboard steps and the
> integration checklist in `docs/` to pass. See “Known limitations” below.

---

## Architecture

```
                    inbound SMTP                    outbound HTTPS
  sender ───────────────▶ Cloudflare Email Routing ──────────────┐
                              │                                  │
                              ▼                                  ▼
                    apps/email-worker (Worker)            Maileroo Send API
                     ├─ postal-mime parser                 (verified domain)
                     ├─ spam heuristics                    │
                     ├─ R2: raw MIME + attachments         │
                     └─ D1: message + recipients + audit   │
                                                           │
  browser ──▶ apps/web (Next.js on Vercel) ─────────────────┘
              ├─ Database-backed auth (scrypt + opaque sessions)
              ├─ Route handlers under /api/*
              ├─ D1 over the Cloudflare REST API
              └─ R2 over the S3-compatible API (private)
```

### Packages

| Path | Purpose |
| --- | --- |
| `apps/web` | Next.js 16 App Router UI and API routes |
| `apps/email-worker` | Cloudflare Email Worker (inbound pipeline) |
| `packages/database` | Drizzle schema, migrations, D1 HTTP client |
| `packages/shared` | Runtime-neutral validation, spam scoring, sanitisation, email helpers |

Both runtimes import the same schema and shared helpers. `packages/shared`
contains no Node or Cloudflare APIs, so it runs unchanged in both.

### Why two D1 access paths

The Worker uses the native `D1Database` binding. Vercel has no Workers binding,
so `packages/database/src/http-d1.ts` implements the small `D1Database` surface
that `drizzle-orm/d1` calls, routed through `POST /accounts/{id}/d1/database/{id}/raw`.
There is one query builder and one schema either way.

---

## Requirements

- Node.js ≥ 22 (developed on Node 26)
- pnpm 10 (`corepack enable`)
- A Cloudflare account with the domain on Cloudflare DNS
- A Vercel account
- A Maileroo account (sending is not faked; without a key, auth emails and
  outbound mail fail loudly)

---

## Local setup

```bash
pnpm install

cp .env.example .env
# fill in the values; see docs/vercel.md and docs/cloudflare-dns.md
#
# apps/web/next.config.ts loads the workspace-root `.env`, so one file serves
# the web app (and keeps parity with the Worker's configuration). An
# `apps/web/.env.local` file still works and takes precedence.

pnpm db:migrate:remote     # or db:migrate:local for `wrangler dev`

# Create the first administrator (there is no public registration).
# Passwords are stored as self-describing scrypt hashes in D1.
pnpm --filter web create-user -- \
  --email admin@example.com \
  --password 'change-this-password' \
  --name "Administrator" \
  --role admin

pnpm dev                   # http://localhost:3000
```

## Accounts and access

This is a private deployment:

- The public site exposes **only the login page**. There is no self-service
  registration, email verification or password-reset email.
- There is no sign-up API; `/register` redirects to `/login`.
- Only a platform administrator can create mailboxes and accounts.
- An administrator signs in at `/admin`, then creates each company member with an
  email/password pair, optionally granting access to a mailbox.
- If the login address is on `MAIL_DOMAIN`, it is also provisioned as an address
  on that mailbox, so inbound mail to it lands in the shared company mailbox.
- Mailbox roles (`admin`, `member`, `readonly`) control access; platform admins
  can reset passwords, which also revokes the member's sessions.

The email worker runs separately:

```bash
pnpm --filter email-worker dev
```

### Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Next.js dev server |
| `pnpm build` | Production build of the web app |
| `pnpm build:worker` | `wrangler deploy --dry-run` for the worker |
| `pnpm typecheck` | TypeScript across all packages |
| `pnpm lint` | ESLint across all packages |
| `pnpm test` | Vitest across all packages |
| `pnpm verify` | typecheck + lint + test (the gate used throughout development) |
| `pnpm db:generate` | Generate a Drizzle migration from `schema.ts` |
| `pnpm db:migrate:local` | Apply migrations to the local D1 database |
| `pnpm db:migrate:remote` | Apply migrations to the deployed D1 database |

---

## Data model

21 domain tables plus the auth tables `user`, `session`, `account` and
`verification` (25 total). Authentication itself only uses `user`, `session`
and `account`; `verification` is retained for schema compatibility:

`mailboxes`, `email_addresses`, `mailbox_members`, `mailbox_permissions`,
`folders`, `mailbox_settings`, `messages`, `message_recipients`,
`attachments`, `drafts`, `labels`, `message_labels`, `message_flags`,
`contacts`, `blocked_senders`, `allowed_senders`, `sending_logs`,
`webhook_events`, `email_events`, `spam_reports`, `audit_logs`.

Rules enforced by the schema and code:

- UUID text primary keys generated with Web Crypto.
- Email addresses normalised to lowercase.
- UTC epoch-millisecond timestamps.
- Soft delete (`deleted_at`) where recovery matters.
- Message bodies are bounded and truncated to 512 KiB before storage; the raw
  MIME always stays in R2.
- No binaries in D1.
- Every inbound write is preceded by an R2 upload; failures roll the objects
  back so retries cannot leave orphans.

---

## API

All routes require an authenticated, email-verified session unless noted.
Mailbox routes check membership and permissions on every request.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness (public) |
| `POST` | `/api/auth/login` | Email + password sign-in (public) |
| `POST` | `/api/auth/logout` | Revoke the current session |
| `GET` | `/api/auth/session` | Current session user |
| `GET` | `/api/me` | Current user + mailboxes |
| `GET/POST` | `/api/admin/users` | Administrator: list / create accounts |
| `PATCH` | `/api/admin/users/:userId` | Administrator: role / name / password reset |
| `GET` | `/api/admin/mailboxes` | Administrator: all mailboxes for assignment |
| `GET/POST` | `/api/mailboxes` | List / create mailboxes |
| `GET/PATCH/DELETE` | `/api/mailboxes/:id` | Read / rename / soft-delete |
| `GET/POST` | `/api/mailboxes/:id/addresses` | List / add addresses |
| `PATCH/DELETE` | `/api/mailboxes/:id/addresses/:addressId` | Update / remove |
| `GET/POST` | `/api/mailboxes/:id/members` | List / add members |
| `PATCH/DELETE` | `/api/mailboxes/:id/members/:memberId` | Role / remove |
| `GET/POST` | `/api/mailboxes/:id/folders` | List / create custom folders |
| `PATCH/DELETE` | `/api/mailboxes/:id/folders/:folderId` | Rename / delete |
| `GET` | `/api/mailboxes/:id/messages` | Paginated list (folder, label, flags) |
| `GET/PATCH/DELETE` | `/api/mailboxes/:id/messages/:messageId` | Detail / flags / trash |
| `POST` | `/api/mailboxes/:id/messages/bulk` | Bulk actions |
| `GET` | `/api/mailboxes/:id/messages/:messageId/raw` | Download original MIME |
| `GET` | `/api/mailboxes/:id/messages/:messageId/attachments/:attachmentId` | Download attachment |
| `GET` | `/api/mailboxes/:id/search` | Substring search |
| `POST` | `/api/mailboxes/:id/attachments` | Signed direct-to-R2 upload URL |
| `POST` | `/api/mailboxes/:id/send` | Send through Maileroo |
| `GET/POST` | `/api/mailboxes/:id/drafts` | List / create drafts |
| `GET/PATCH/DELETE` | `/api/mailboxes/:id/drafts/:draftId` | Draft lifecycle |
| `GET/POST` | `/api/mailboxes/:id/labels` | List / create labels |
| `PATCH/DELETE` | `/api/mailboxes/:id/labels/:labelId` | Rename / delete |
| `GET/PATCH` | `/api/mailboxes/:id/settings` | Mailbox settings |
| `GET/POST` | `/api/mailboxes/:id/contacts` | List / create contacts |
| `PATCH/DELETE` | `/api/mailboxes/:id/contacts/:contactId` | Update / remove |
| `GET/POST/DELETE` | `/api/mailboxes/:id/senders` | Block/allow rules |
| `GET/POST` | `/api/mailboxes/:id/spam-reports` | List / report spam |
| `PATCH` | `/api/mailboxes/:id/spam-reports/:reportId` | Triage report |
| `GET` | `/api/mailboxes/:id/audit-logs` | Audit trail |
| `GET` | `/api/mailboxes/:id/events` | Delivery/open/click events |
| `POST` | `/api/webhooks/maileroo` | Signed provider webhook (public) |

---

## Security model

- **Auth**: custom database-backed email/password. Passwords use scrypt with a
  unique salt; the session cookie is a random opaque token and only its SHA-256
  hash is stored in `session.token`. **Public sign-up is disabled**; accounts
  are provisioned by an administrator. Sessions last 30 days and are revoked on
  logout or an administrative password reset.
- **RBAC**: platform `user`/`admin` role plus per-mailbox
  `owner`/`admin`/`member`/`readonly` roles and granular permissions.
- **Tenant isolation**: every message, folder, label and attachment query is
  scoped by mailbox membership; missing access returns 404, not 403.
- **CSRF**: same-origin checks on writes; session cookies are HTTP-only and
  SameSite=Lax.
- **HTML**: untrusted HTML is allowlist-sanitised, then rendered in an iframe
  with `sandbox=""` and a restrictive CSP. Remote images are blocked until the
  user opts in. `javascript:`, event handlers, forms and remote frames cannot
  survive the sanitiser.
- **Storage**: R2 is private. Attachments are streamed only after an
  authorisation check; object keys never contain user-controlled filenames.
- **Webhooks**: HMAC-SHA256 over the raw body; invalid signatures are recorded
  and rejected without applying the event. `(provider, delivery_id)` makes
  processing idempotent.
- **Inbound authentication**: SPF/DKIM/DMARC results are read from the raw
  `Authentication-Results` header, only the first field is trusted, and only
  when its authserv-id is `mx.cloudflare.net`.
- **Logging**: structured JSON without bodies, credentials or tokens.

---

## Tests

```bash
pnpm verify
```

Coverage highlights:

- `packages/shared` (196 tests): address parsing, header parsing, spam scoring,
  sender-pattern rules, HTML sanitiser, UTF-8 truncation, schemas.
- `packages/database` (6 tests): the D1 HTTP shim’s single/batch envelopes,
  object rebuilding, boolean serialisation, binary rejection and error mapping.
- `apps/email-worker` (21 tests): recipient resolution, size limits, header
  parsing, attachment budget, spam routing, allow/block precedence, duplicate
  Message-IDs, inline attachments, R2 rollback on DB/upload failure.
- `apps/web` (14 tests): MIME header-injection prevention, attachments in raw
  MIME, HTML-to-text, Maileroo webhook signatures, outbox key scoping and
  scrypt password hashing (round-trip, bad password, fresh salt, legacy hash).

These are unit/integration tests with fakes. They do not replace the live
end-to-end checklist in `docs/troubleshooting.md`.

---

## Deployment order

1. Create the D1 database and R2 bucket, apply migrations
   (`docs/email-worker.md`).
2. Configure Cloudflare Email Routing and DNS (`docs/cloudflare-dns.md`).
3. Deploy the email worker and bind the route (`docs/email-worker.md`).
4. Verify the sending domain and create the webhook in Maileroo
   (`docs/maileroo.md`).
5. Deploy the web app to Vercel with all environment variables
   (`docs/vercel.md`).
6. Run the end-to-end checklist and only then call the deployment production.

---

## Known limitations

These are deliberate scope boundaries, documented so nothing is mistaken for a
finished feature:

- **Auto-reply** settings are stored, but the inbound worker does not send
  automatic replies yet. The UI says so; no message is silently dropped.
- **Plain-text compose** only. Inbound HTML is sanitised and rendered; outbound
  mail is sent as text (Maileroo generates the HTML part).
- **Substring search** over subject/sender/body text. There is no full-text
  index or attachment-content search.
- **No real-time push**: the UI polls via TanStack Query invalidation/refetch.
- **D1 HTTP batch atomicity**: unlike the Workers binding, the HTTP API does not
  document `batch` as a transaction. Writes that span multiple statements are
  ordered so a retry is safe, and partial failures are surfaced; the Worker path
  uses the native atomic batch.
- **Outbound attachment uploads** require a CORS rule on the R2 bucket (see
  `docs/cloudflare-dns.md`).
- **No mailbox quota enforcement** in the inbound worker; the column exists and
  is displayed, but a mailbox cannot yet be blocked by size.
- **Inline `cid:` images** are stored and downloadable but are not rendered in
  the message iframe, because the iframe’s CSP allows no remote loads. This is
  consistent with the remote-image blocking policy.

---

## Documentation

- [`docs/vercel.md`](docs/vercel.md) — Vercel project, environment, build
- [`docs/cloudflare-dns.md`](docs/cloudflare-dns.md) — DNS, Email Routing, R2 CORS
- [`docs/email-worker.md`](docs/email-worker.md) — D1, R2, wrangler, deployment
- [`docs/maileroo.md`](docs/maileroo.md) — domain verification, API key, webhook
- [`docs/troubleshooting.md`](docs/troubleshooting.md) — symptoms and fixes
