# Deploying the web app on Vercel

The web app is a standard Next.js 16 App Router project inside a pnpm
workspace. Vercel builds it from `apps/web` while installing dependencies from
the repository root.

## 1. Import the repository

1. Push the repository to GitHub/GitLab/Bitbucket.
2. In Vercel, **Add New → Project** and import the repository.
3. Set **Root Directory** to `apps/web`.
4. Framework preset: **Next.js**.
5. Install command: `pnpm install` (Vercel runs it from the repository root
   when the workspace is detected).
6. Build command: `pnpm build` (this runs `next build` inside `apps/web`).
7. Output directory: leave the default (`.next`).

Node 22 or newer is required. Set the project’s Node version accordingly
(Settings → General → Node.js Version).

## 2. Environment variables

Add every key from the root `.env.example` in
**Project → Settings → Environment Variables**. Production values:

| Variable | Notes |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | `https://mail.example.com` |
| `ENVIRONMENT` | `production` |
| `MAIL_DOMAIN` | The domain Cloudflare receives mail for |
| `CLOUDFLARE_ACCOUNT_ID` | Account that owns D1/R2 |
| `CLOUDFLARE_D1_DATABASE_ID` | From `wrangler d1 create snexmaildb` |
| `CLOUDFLARE_D1_API_TOKEN` | Token with **D1 Read** and **D1 Write** |
| `R2_ACCESS_KEY_ID` | R2 API token access key |
| `R2_SECRET_ACCESS_KEY` | R2 API token secret |
| `R2_BUCKET_NAME` | `mail-storage` |
| `MAILEROO_API_KEY` | Sending key from Maileroo |
| `MAILEROO_WEBHOOK_SECRET` | Signing secret from the Maileroo webhook |
| `MAILEROO_FROM_EMAIL` | Must be on a verified Maileroo sending domain |
| `MAILEROO_FROM_NAME` | Display name for transactional mail |

Secrets are read lazily at request time, so a build without them succeeds, but
every authenticated route will fail until they are present.

## 3. Cloudflare API token

Create a **custom API token** (My Profile → API Tokens → Create Token):

- Permissions: **Account → D1 → Edit**
- Resources: the specific account (and database if the token UI allows it)

Do not use the Global API Key. The app only needs D1; R2 uses a separate
S3-compatible token.

## 4. Domain and TLS

1. Add `mail.example.com` (or your chosen hostname) in Vercel → Domains.
2. Create the DNS record Vercel asks for in Cloudflare DNS.
3. Keep the record **DNS only** (grey cloud). Proxying a Next.js app through
   the Cloudflare proxy is possible but is not part of the tested configuration;
   if you enable it, set SSL/TLS mode to **Full (strict)**.
4. Wait for the certificate to be issued.

## 5. Runtime notes

- Route handlers that stream attachments/raw MIME run on the Node.js runtime.
- Request bodies are capped by Vercel (4.5 MB). This is why outbound
  attachments use signed direct-to-R2 uploads instead of posting base64 through
  Vercel; see `docs/cloudflare-dns.md` for the required CORS rule.
- `cache-control: no-store` is set on all API responses.
- Deployment protection / password protection must be disabled for
  `/api/webhooks/maileroo`, otherwise Maileroo receives an HTML login page
  instead of a 2xx.

## 6. Post-deploy verification

```bash
curl -s https://mail.example.com/api/health
# {"status":"ok","service":"web","time":"..."}
```

Then create the first administrator (public sign-up is disabled):

```bash
pnpm --filter web create-user -- \
  --email admin@example.com \
  --password 'a-strong-password' \
  --name "Administrator" \
  --role admin
```

Sign in at `/login`, open `/admin`, create the company accounts, then create
the shared mailbox from `/mail`. The full checklist is in
`docs/troubleshooting.md`.
