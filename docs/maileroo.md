# Maileroo: sending domain, API key and webhook

Maileroo delivers every outbound message and every authentication email. The
integration is real: if the API key or domain is misconfigured, sends fail with
an error and the app does not pretend the message was delivered.

Official docs: <https://maileroo.com/docs/api-reference/emails/send-email>

## 1. Verify the sending domain

1. Log in to <https://app.maileroo.com>.
2. **Domains → Add Domain**, enter `example.com` (the same `MAIL_DOMAIN`).
3. Maileroo shows DNS records. Add them in Cloudflare DNS:

   | Type | Name | Value |
   | --- | --- | --- |
   | TXT | `example.com` | `v=spf1 include:_spf.maileroo.com ~all` (merge with the existing SPF — see below) |
   | CNAME | `maileroo._domainkey.example.com` | value shown by Maileroo |
   | TXT | `_dmarc.example.com` | `v=DMARC1; p=none; rua=mailto:dmarc@example.com` |

   Maileroo may show an additional verification TXT record. Add exactly what
   the dashboard shows; the DKIM target is unique per account.

4. Merge SPF instead of creating a second record:

   ```
   v=spf1 include:_spf.mx.cloudflare.net include:_spf.maileroo.com ~all
   ```

5. Wait for Maileroo to report **Verified**. DNS changes can take minutes to
   hours.

## 2. Create the API key

In Maileroo: **Domains → select the verified domain → Overview → Sending Keys →
New Key**. Copy the key to `MAILEROO_API_KEY` in Vercel and the root `.env`.

Maileroo authenticates sending keys with the `X-API-Key` header. A `401` with
“You have used an invalid API key” means the key is revoked, belongs to another
account, or was copied incorrectly — create a new sending key.

The from address (`MAILEROO_FROM_EMAIL`) must be on the verified domain.

## 3. Create the webhook

1. Maileroo → **Webhooks → Add Webhook**.
2. URL: `https://mail.example.com/api/webhooks/maileroo`.
3. Subscribe to: `accepted`, `delivered`, `rejected`, `recipient deferred`,
   `failed`, `opened`, `clicked`, `complained`.
4. Copy the signing secret to `MAILEROO_WEBHOOK_SECRET`.

The webhook signs the **raw request body** with HMAC-SHA256 and sends the hex
digest in `x-maileroo-signature`. It also sends
`x-maileroo-delivery-id: <deliveryID>-<attempt>`, which the app uses for
idempotency. Do not put the webhook behind Vercel deployment protection.

### Verify locally

Compute the digest of a captured body:

```bash
printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$MAILEROO_WEBHOOK_SECRET" -hex
```

The output must equal the header. The app accepts an optional `sha256=` prefix
and uppercase hex, but rejects invalid hex, a modified body, or a missing
header.

## 4. Send a test message

```bash
curl -s https://smtp.maileroo.com/api/v2/emails \
  -H "X-API-Key: $MAILEROO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "from": {"address": "noreply@example.com", "display_name": "SNexMail"},
    "to": [{"address": "you@example.net"}],
    "subject": "SNexMail test",
    "plain": "If you can read this, the sending domain works."
  }'
```

Expected response:

```json
{ "success": true, "message": "...", "data": { "reference_id": "24hex..." } }
```

## 5. How the app uses Maileroo

- `apps/web/lib/maileroo.ts` — outbound send request, error classification and
  webhook signature verification. Authentication does not use email.
- `apps/web/lib/send.ts` — outbound flow. The message and a `queued` sending log
  are written first; only after Maileroo returns `success: true` is the log
  marked `accepted`. If Maileroo rejects the message, the R2 objects and the
  outbound message are removed, the log is kept as a failed attempt, and the
  composer shows the failure.
- `apps/web/app/api/webhooks/maileroo/route.ts` — verifies the signature,
  records the event idempotently, updates `sending_logs`, and appends to
  `email_events`.

Status mapping: `accepted`/`delivered`/`opened`/`clicked`/`complained` →
`accepted`; `failed`/`rejected` → `failed`; `deferred` → `sending`.

Provider errors: `429` and `5xx` are retryable; `503` carries a
`Retry-After` (30 s default); `413` is a payload problem and is never retried
unchanged.

## 6. Maileroo checklist

- [ ] Domain verified in Maileroo
- [ ] SPF merged, exactly one TXT record
- [ ] DKIM CNAME resolves
- [ ] DMARC present
- [ ] API key copied to Vercel
- [ ] Webhook created and signing secret copied
- [ ] `/api/webhooks/maileroo` is publicly reachable
- [ ] Test send returns a 24-character hex `reference_id`
- [ ] A delivered event appears in Maileroo and in the app’s events API
