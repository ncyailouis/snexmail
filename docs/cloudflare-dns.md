# Cloudflare DNS, Email Routing and R2

Two independent Cloudflare features are involved:

1. **Email Routing** receives inbound mail and invokes the Worker.
2. **R2** stores raw MIME and attachments privately.

Maileroo is used only for *sending*; it does not need MX records.

## 1. Enable Email Routing

1. Cloudflare dashboard → select the zone (`example.com`).
2. **Email → Email Routing** → **Enable Email Routing**.
3. Cloudflare offers to add the required MX and SPF records. Accept them.
   Typical records (do not hand-edit if the dashboard manages them):

   | Type | Name | Value | Priority |
   | --- | --- | --- | --- |
   | MX | `example.com` | `route1.mx.cloudflare.net` | 21 |
   | MX | `example.com` | `route2.mx.cloudflare.net` | 22 |
   | MX | `example.com` | `route3.mx.cloudflare.net` | 23 |
   | TXT | `example.com` | `v=spf1 include:_spf.mx.cloudflare.net ~all` | — |

4. Email Routing also publishes a DKIM record used when it forwards mail.
   Leave it in place.

> If the zone already has an MX record for another provider, Email Routing
> cannot coexist with it on the same hostname. Move the other provider to a
> subdomain or remove it.

## 2. Combine SPF with Maileroo

There must be **exactly one** SPF TXT record at the apex. Replace the
Cloudflare-generated value with:

```
v=spf1 include:_spf.mx.cloudflare.net include:_spf.maileroo.com ~all
```

The first include authorises Cloudflare’s forwarding infrastructure; the second
authorises Maileroo’s sending servers.

## 3. Add the Worker route

After the worker is deployed (`docs/email-worker.md`):

1. **Email → Email Routing → Routes**.
2. Enable **Catch-all address**.
3. Action: **Send to a Worker**.
4. Select `email-worker`.
5. Save.

All addresses on the domain now reach the Worker. The Worker resolves the
envelope recipient against `email_addresses`; unknown recipients are rejected
at SMTP level, so mail is not silently accepted.

## 4. DMARC

Start in monitoring mode and tighten after a week of reports:

```
_dmarc.example.com  TXT  "v=DMARC1; p=none; rua=mailto:dmarc@example.com; adkim=r; aspf=r; pct=100"
```

Once SPF and DKIM are confirmed for both Cloudflare forwarding and Maileroo,
move to `p=quarantine`, then `p=reject`. Do not jump to reject first: forwarded
mail frequently breaks strict alignment.

## 5. R2 bucket and CORS

The deployed bucket is **`snmailr2`**. Keep it **private**; the app streams
objects through authenticated routes.

Outbound attachment uploads go directly from the browser to R2 using a signed
PUT URL, so the bucket needs a CORS policy. The policy lives in the repository
at `apps/email-worker/r2-cors.json`:

```json
{
  "rules": [
    {
      "allowed": {
        "origins": [
          "https://w3bma1l.snextech.org",
          "http://localhost:3000"
        ],
        "methods": ["GET", "PUT", "HEAD"],
        "headers": ["content-type"]
      },
      "exposeHeaders": ["etag"],
      "maxAgeSeconds": 3600
    }
  ]
}
```

Apply it with Wrangler from the repository root:

```bash
pnpm --filter email-worker exec wrangler r2 bucket cors set snmailr2 \
  --file r2-cors.json --force
```

Verify:

```bash
pnpm --filter email-worker exec wrangler r2 bucket cors list snmailr2
```

If the frontend moves to another hostname, update `origins` in `r2-cors.json`
and re-apply. Without this rule the composer shows an upload error and no
message is sent.

## 6. R2 API token

Dashboard → **R2 → Manage R2 API Tokens → Create API Token**:

- Permissions: **Object Read & Write**
- Scope: the `snmailr2` bucket only
- TTL: no expiry (rotate manually)

Copy the **Access Key ID** and **Secret Access Key** into
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. These are not the Cloudflare
global key and not the D1 API token.

## 7. DNS checklist

- [ ] MX records point at `*.mx.cloudflare.net`
- [ ] Exactly one SPF TXT record, including both Cloudflare and Maileroo
- [ ] Maileroo DKIM CNAME (`maileroo._domainkey`) published and verified
- [ ] Cloudflare Email Routing DKIM record still present
- [ ] DMARC record present
- [ ] `w3bma1l.snextech.org` resolves to Vercel (DNS-only)
- [ ] Catch-all route sends to `email-worker`
- [ ] R2 bucket is private and has the CORS policy above
