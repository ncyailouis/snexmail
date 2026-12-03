# Troubleshooting and production checklist

## Symptom → cause → fix

### The build fails before any request

- **Missing env vars during build** should not happen: configuration is read
  lazily. If a module throws at import time, check that you did not add a
  top-level `serverEnv()` call. Run `pnpm verify` and `pnpm --filter web build`
  locally first.
- **`Missing required environment variable: ...`** at runtime means the root
  `.env` is absent or incomplete. `apps/web/next.config.ts` loads
  `<repo>/.env`; after editing it, restart `next dev` (config changes trigger a
  restart, but a plain page refresh is not enough). `apps/web/.env.local` is an
  alternative that Next loads natively.

### Every API returns 500

1. Check Vercel logs for `api.unhandled` and `Missing required environment
   variable`.
2. Verify `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID` and
   `CLOUDFLARE_D1_API_TOKEN`.
3. The token needs **D1 Read** and **D1 Write** on that account. A token that
   can list databases but not query them produces `HTTP 403`.
4. `D1 query failed: no such table: user` means the schema was never applied to
   that database. Run `pnpm db:migrate:remote` (the scripts now point at
   `apps/email-worker/wrangler.toml`), then confirm:
   `wrangler d1 execute snexmaildb --remote --config apps/email-worker/wrangler.toml --command "select name from sqlite_master where type='table';"`.

### Login redirects back to /login

- The session cookie is `snexmail_session`; confirm it is present and not
  blocked. Clear cookies for the site and sign in again.
- Changing `NEXT_PUBLIC_APP_URL` does not invalidate sessions, but changing the
  hostname does (cookies are host-scoped).
- If the app is behind a proxy, make sure the public host is forwarded
  unchanged.

### “Sign-ups are disabled” / the register page redirects

Expected. This private deployment has no public registration and no email
verification. Provision accounts from `/admin`, or use
`pnpm --filter web create-user` for the first administrator / recovery.

### “Invalid email or password”

- Confirm the account exists in `/admin` (or query the `user` table).
- Passwords are scrypt hashes in `account.password`; they cannot be read back.
  Reset one with `/admin → Reset password` or:
  `pnpm --filter web set-password -- --email <email> --password '<new password>'`.
- After 10 failed attempts in 15 minutes the login endpoint returns **429**.
  Wait for the window to pass (the limiter is per server instance).
- Do not include quotation marks around the password.

### “This account has not been activated”

`user.email_verified` is `0`. Administrator-created accounts are inserted as
verified; if a row was created manually, set it to `1` or recreate the account
from `/admin`.

### Inbound mail never arrives

1. Cloudflare dashboard → **Email → Email Routing** shows the MX/SPF records as
   active. If another provider’s MX records exist on the apex, routing cannot
   work.
2. **Routes → Catch-all** must be enabled and point at `email-worker`.
3. `wrangler tail email-worker` while sending a test. No log line means the
   message never reached the Worker (DNS/routing problem).
4. `inbound.unknown_recipient` means the envelope address is not in
   `email_addresses` (or is inactive). Create/activate it in Settings →
   Addresses.
5. `inbound.store_failed` means D1 or R2 failed. Check the binding names (`DB`,
   `MAIL_STORAGE`) and the `database_id`.
6. A migrated database but unapplied schema produces “no such table” errors in
   the Worker log.

### Worker 1101 / uncaught exception

- Read `wrangler tail`. The pipeline intentionally throws after cleaning up so
  Cloudflare retries; repeated `inbound.store_failed` with the same error means
  a persistent configuration issue, not a transient one.
- `mailbox <id> has no inbox folder` means provisioning was interrupted.
  Recreate the mailbox or insert the missing system folders.

### Message is stored but the attachment download 404s

- The R2 object key exists in D1 but not in the bucket (partial upload that was
  not rolled back). Re-send the message.
- Verify `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` belong to the same account
  and bucket as `MAIL_STORAGE`.

### Composer attachment upload fails

- Errors like `Uploading "x" failed (403)` almost always mean the R2 **CORS**
  policy is missing or does not include the app origin. Apply the policy in
  `docs/cloudflare-dns.md`.
- `413` means Vercel’s request body limit was hit — attachments must use the
  signed upload path, not a JSON body.
- `404 Attachment ... was not uploaded` means the signed PUT did not complete
  before send. Reattach the file.

### Send returns 422 / 502

- `422` means Maileroo rejected the message (bad from address, unverified
  domain, invalid recipient). The message is **not** in Sent; fix the input and
  retry.
- `502` is a transient provider/network failure. Retry after the
  `retryAfterSeconds` value. The failed attempt remains in `sending_logs`.
- `413` from Maileroo means the payload is too large and must not be retried
  unchanged.

### Webhook returns 401

- The signature is computed over the **raw** body. A proxy or framework that
  re-serialises JSON before verification will break it. Next’s `request.text()`
  is used, so this should not happen in the app itself.
- Confirm `MAILEROO_WEBHOOK_SECRET` matches the webhook exactly.
- Vercel deployment protection must be off for this path.
- Invalid events are recorded in `webhook_events` with `signature_valid = 0`
  for investigation.

### Webhook returns 200 but the app shows no delivery events

- The event’s `reference_id` did not match a `sending_logs.reference_id`.
  Check the payload in `webhook_events`.
- Only events after the message was accepted can match. Auth emails are not
  linked to a mailbox message.
- Event names are matched case-insensitively; unknown names are stored but do
  not change a status.

### Duplicate messages

- Redelivery with the same Message-ID is skipped (`inbound.duplicate`).
- Senders that omit Message-ID cannot be de-duplicated; this is a protocol
  limitation. The raw copy still distinguishes them.

### Search finds nothing

Search is a case-insensitive substring match over subject, sender and the
stored text/snippet. It does not search attachments, HTML-only content beyond
the stored body, or messages that were permanently deleted.

### Times look wrong

All timestamps are stored in UTC milliseconds and rendered in the browser’s
local timezone. A server-side log timestamp is always UTC.

---

## Before calling the deployment production

Run every item against the deployed stack. Unit tests do not prove DNS,
provider contracts, or R2 permissions.

### Authentication and provisioning

- [ ] The login page is the only public entry point; `/register` redirects to `/login`
- [ ] `POST /api/auth/sign-up/email` is not exposed (404); only `/api/auth/login` exists
- [ ] The bootstrap administrator can sign in at `/login`
- [ ] `/admin` is reachable by the administrator and redirects other users to `/mail`
- [ ] An administrator creates a member; the member can sign in immediately
- [ ] A password reset from `/admin` works and signs out the member's old sessions
- [ ] `pnpm --filter web set-password` can reset a password without a session
- [ ] Signing out removes access to `/mail` and `/admin`

### Mailboxes and permissions

- [ ] As the administrator, create the company mailbox; the primary address, six system folders and settings row exist
- [ ] Add a member with an address on the mail domain; the address is provisioned automatically
- [ ] Set a member to `readonly`; it cannot send, rename or invite
- [ ] Remove the member; access is revoked on the next request
- [ ] Add a second address and set it as primary

### Inbound

- [ ] Send from an external provider to the primary address; it appears in Inbox within a minute
- [ ] Send to `address+tag@domain`; it is delivered to the base mailbox
- [ ] Send to an unknown address; SMTP is rejected and no row is written
- [ ] A message with an attachment stores the file and the `.eml` downloads
- [ ] A message over the attachment budget skips the excess and logs it
- [ ] `Authentication-Results` badges show verified only when Cloudflare signed the header
- [ ] Remote images are blocked until “Load images” is pressed

### Spam controls

- [ ] Block a domain; a new message from it lands in Spam with status `blocked`
- [ ] Allow the same address; it lands in Inbox with status `allowed`
- [ ] A block rule wins over an allow rule

### Outbound

- [ ] Send to an external mailbox; it arrives
- [ ] The received headers show SPF, DKIM and DMARC pass for the sending domain
- [ ] The message appears in Sent with a downloadable `.eml`
- [ ] A deliberate provider rejection leaves Sent unchanged and records a failed sending log
- [ ] The Maileroo webhook records `delivered` and it appears in the events API

### Security

- [ ] `curl` an attachment URL without a session cookie → 401
- [ ] `curl` an attachment URL for a mailbox you do not belong to → 404
- [ ] Send an HTML message containing `<script>` and an `onerror` handler; neither executes
- [ ] Send a message with `javascript:` links; they are stripped
- [ ] A crafted attachment filename (`../../x`) is sanitised in the UI and does not affect the R2 key

### Operations

- [ ] `wrangler tail` shows structured JSON without message bodies
- [ ] Audit log records mailbox, address, member, message and sender changes
- [ ] D1 and R2 backups/exports are configured
- [ ] Secrets are stored only in Vercel/Cloudflare, not in the repository
