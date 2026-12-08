# AutoReel Studio v2 — content SaaS

Customers sign up, add **their own API keys**, pay a **monthly or yearly subscription**, and get:

Research → Script → Video → Professional edit (HyperFrames) → **Posters** → Auto-upload (Buffer)

- **Frontend:** React 18 + Vite (`/client`)
- **Backend:** Node 22 + Express (`/server`)
- **Database:** MySQL / MariaDB — manage it in **phpMyAdmin** (`/database/schema.sql`)
- **Payments:** Razorpay Subscriptions (India: cards, UPI Autopay, netbanking mandates)

---

## Which API keys are needed?

### You (the owner) — in `server/.env`

| Key | Required? | Where | Cost |
|---|---|---|---|
| `APP_SECRET` | **Yes** | run `npm run secret` | free — encrypts customers' keys |
| MySQL login (`DB_*`) | **Yes** | your hosting / XAMPP | free |
| `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET` | **Yes, to charge** | Razorpay Dashboard → Account & Settings → API Keys | per-transaction fee — see razorpay.com/pricing |
| `RAZORPAY_WEBHOOK_SECRET` | **Yes, to charge** | Razorpay Dashboard → Webhooks (you choose it) | — |
| `RAZORPAY_PLAN_MONTHLY` / `_YEARLY` | **Yes, to charge** | created by `npm run billing:plans` | — |

Your server also needs Node 22+, FFmpeg and Chrome (for HyperFrames rendering). You do **not** need any AI keys:
each customer uses their own.

### Your customers — on the in-app "API keys" page (stored encrypted)

| Key | Needed for | Where | Cost |
|---|---|---|---|
| **AI writer**: Google Gemini *(or Groq / OpenRouter / Claude)* | research, scripts, poster copy, AI motion design | aistudio.google.com/apikey | **free tier** |
| *(nothing)* — **Openverse** | stock photos for posters + photo-based video scenes | built in, **no key needed** | **free** |
| **Unsplash** *(optional)* | higher-quality stock photos | unsplash.com/oauth/applications | **free** (50 searches/hour to start) |
| **Pixabay** / Pexels *(optional)* | stock **video** clips | pixabay.com/api/docs | free |
| **Buffer** | auto-upload to Instagram, YouTube, LinkedIn, X… | publish.buffer.com/settings/api | free plan available |
| Cloudflare Account ID + token *(optional)* | AI-generated poster images (FLUX) | dash.cloudflare.com | free daily allowance |
| ElevenLabs *(optional)* | premium voiceover (free Edge voices are built in) | elevenlabs.io | paid |
| Replicate *(optional)* | AI video clips instead of stock | replicate.com | paid |

Every key has a **Test connection** button. Secrets are AES-256-GCM encrypted in MySQL and never sent back to the browser.

---

## Setup

### 1. Database (phpMyAdmin)
phpMyAdmin → **Import** → `database/schema.sql` → **Go**.

> **Upgrading from v1?** v1 tables have no `user_id`. Drop the old `autoreel` database first
> (phpMyAdmin → autoreel → Operations → *Drop the database*), then import. Your v1 test data is removed.

### 2. Server
```bash
cd server
cp .env.example .env
npm install
npm run secret            # paste the output into APP_SECRET
npm run dev               # http://localhost:5000
```
With `RAZORPAY_KEY_ID` empty, **billing is off** and every account has full access — good for trying it out.

### 3. Client
```bash
cd client
npm install
npm run dev               # http://localhost:5173
```
Open it and **sign up — the first account becomes the admin** (always full access, sees the Admin page).

### 4. Turn on subscriptions (Razorpay)
1. Create a Razorpay account and complete KYC. Use **Test Mode** keys (`rzp_test_…`) first.
2. Put `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `server/.env`.
3. Create your plans (prices in ₹):
   ```bash
   npm run billing:plans -- --monthly 499 --yearly 4999
   ```
   Paste the two printed `RAZORPAY_PLAN_…` lines into `.env`.
4. Razorpay Dashboard → **Webhooks** → Add:
   - URL: `https://YOUR-DOMAIN/api/billing/webhook`
   - Secret: any long random string → also put it in `RAZORPAY_WEBHOOK_SECRET`
   - Events: `subscription.authenticated, activated, charged, pending, halted, cancelled, completed, paused, resumed`
5. Optional: `TRIAL_DAYS=7` (0 = pay before using).
6. Restart. The landing page now shows your prices, and customers subscribe from **Billing**.
   Test cards and UPI IDs for Test Mode are listed in Razorpay's docs ("Test Subscriptions").
7. When you're ready to go live: switch to Live keys, run `billing:plans` again with the live keys, update the webhook.

**How access works:** admin → always; billing off → always; active/authenticated/pending subscription → yes;
cancelled → until the end of the paid period; trial → until `trial_ends_at`; otherwise videos/posters/autopilot are
locked (customers can still sign in, manage keys and pay). Webhooks keep status in sync; failed renewals
(`halted`) lock access until the customer pays.

### 5. Go public (needed for Instagram and Buffer)
Buffer downloads finished videos/posters from `PUBLIC_BASE_URL/media/…`, so the server must be reachable on the internet:
```bash
cd client && npm run build                 # creates client/dist, served by the Node server
cd ../server && npm start                  # one process serves app + API on PORT
```
Run behind Nginx/Caddy with HTTPS, set `PUBLIC_BASE_URL=https://your-domain`, and keep it running with
`pm2 start src/index.js --name autoreel`. 4 GB+ RAM recommended (each render launches Chrome).
Razorpay webhooks also need the public URL.

---

## Direct posting (Instagram, YouTube, LinkedIn)

Customers open **Social accounts**, click **Connect**, log in on the network's own page, and from then on every
video and poster has a **Publish** panel: pick accounts, press Publish. Autopilot can post to them too
(Brand kit → "Autopilot publishes to"). Buffer still works as an optional extra.

You create one developer app per network and put its keys in `server/.env`. In every app, register this
redirect URI (replace the domain): `https://YOUR-DOMAIN/api/social/callback/<instagram|youtube|linkedin>`.
`PUBLIC_BASE_URL` and `CLIENT_ORIGIN` must both be your public https address in production.

| Network | Where | What to switch on | Before going public |
|---|---|---|---|
| Instagram | developers.facebook.com → Create app → add **Instagram** → "API setup with Instagram login" | Permissions `instagram_business_basic`, `instagram_business_content_publish` | **App Review** for both permissions + Business Verification. Until approved, only accounts you add as testers can connect. Customers need a Professional (Business/Creator) account. Instagram downloads the file from your server, so it must be reachable on the public internet. |
| YouTube | console.cloud.google.com → enable **YouTube Data API v3** → OAuth client (Web) | Scopes `youtube.upload`, `youtube.readonly` | OAuth consent-screen verification; until then uploads from unverified apps are locked private. Default quota ≈ 100 uploads/day per Google project — request more in the console. |
| LinkedIn | linkedin.com/developers → Create app | Products **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn** | Posts go to the member's personal profile. Tokens last ~60 days; the app asks customers to reconnect when one expires. |

Tokens are stored encrypted (AES-256-GCM with `APP_SECRET`) and refreshed automatically where the network allows.

### Titles, descriptions & hashtags
Every video and poster gets a publish kit written by the customer's AI: five hook titles, a YouTube title +
description + tags, an Instagram caption with up to 30 hashtags, and a LinkedIn post with 3–5 hashtags.
Spammy tags (#follow4follow etc.) are filtered out. Everything is editable and saved before publishing.
Hashtags are AI suggestions based on the topic — not live trending data.

### Admin panel
Admins see totals, a searchable account list (filters: paying, trial, no access, suspended) and a page per account:
plan & payments, add/end trial days, connected social accounts (disconnect), recent posts, suspend/reactivate,
reset password (shows a temporary password), make/remove admin, and delete account.

### Database upgrades
New tables and columns (`social_accounts`, `oauth_states`, publish kits, account status) are added automatically
when the server starts — no need to re-import the SQL.

## Features

### Posters
Posters page → describe it ("Diwali sale at Chai Corner, flat 40% off, Nov 1–7, chaicorner.in") → pick a size and up to 4 designs:

- **Sizes:** Instagram post 4:5, square, story 9:16, landscape 16:9 (YouTube thumbnail / LinkedIn), A4 print flyer
- **Designs:** Bold, Split, Minimal, Gradient — all use the customer's brand colours, font and logo (Brand kit page)
- **Copy:** the AI writes headline, subheadline, up to 3 points, button text, caption + hashtags, keeping facts exactly; or "write the text myself"
- **Background:** stock photo (Pixabay/Pexels/Unsplash, or Openverse with no key), AI image (Cloudflare FLUX, or Gemini image), uploaded photo, or brand colours only
- Text always fits: headline → subheadline shrink, then the point chips drop
- Edit text, switch design/size, swap the photo, duplicate into another design, **download PNG**, or **post to Buffer**
- Rendered with `hyperframes snapshot` — the same headless-Chrome engine as the videos

### Videos (from v1, now per customer)
Research (Claude web search, or Wikipedia with free AI) → script → stock/AI footage + voiceover → HyperFrames edit
(bold/neon/minimal, or AI motion design that follows your HyperFrames skill) → render → Buffer. Autopilot runs queued topics
with each customer's own keys, and skips customers whose subscription has lapsed.

### Accounts & security
- Email + password (scrypt hashes), server-side sessions in an httpOnly SameSite cookie, login rate-limiting
- Every query is scoped to the logged-in user; private files (`/files`, `/pfiles`) check ownership
- Public `/media` files use random, unguessable names (Buffer must download them)
- API keys encrypted with `APP_SECRET` — **back it up; changing it makes saved keys unreadable**
- Customers can't point the server at arbitrary AI URLs unless you set `ALLOW_CUSTOM_AI_URL=true`
- `MAX_JOBS_PER_USER` limits concurrent renders per customer

---

## Not included yet (good next steps)
- **Password reset by email** — needs an email provider (e.g. Resend, Brevo, Amazon SES). Until then, an admin can delete a user row in phpMyAdmin so they can sign up again.
- **GST invoices** — Razorpay emails payment receipts; for GST-compliant invoices use Razorpay Invoices or your accounting tool.
- **Usage quotas per plan** — not needed while customers bring their own keys; add if you later offer a "keys included" plan.

## API reference (main endpoints)
```
POST /api/auth/signup|login|logout     GET /api/auth/me      PUT /api/auth/password
GET  /api/keys      PUT /api/keys      POST /api/keys/test/:service (ai|pixabay|pexels|buffer|cloudflare|replicate|elevenlabs)
GET  /api/billing/plans (public)   GET /api/billing/status   POST /api/billing/subscribe|verify|cancel|sync
POST /api/billing/webhook (Razorpay, raw body + X-Razorpay-Signature)
GET  /api/posters   POST /api/posters {prompt,size,templates[],bg_source,manual?}
GET|PUT|DELETE /api/posters/:id    POST /api/posters/:id/render|background|duplicate|publish
GET  /api/settings  PUT /api/settings  PUT /api/settings/logo {dataUrl}
GET  /api/admin/users   POST /api/admin/users/:id/trial {days}
… plus the v1 video endpoints (/api/projects, /api/schedule, /api/jobs), now per customer
```

## Stock media without Pixabay
Photos always work through **Openverse** (no key). Only photos licensed for commercial use are searched (CC0, Public Domain, CC BY).
CC BY photos must be credited: posters print the credit in a corner, and published videos get a "📷 Photos: …" line added to the post text.
Without a stock-**video** key, each video scene uses a photo with a slow zoom and pan. Add an Unsplash key for better photos,
or a Pixabay/Pexels key for real video clips.

## Troubleshooting
- **"Razorpay not configured — billing OFF"** in the server log → set the four `RAZORPAY_*` values.
- **Subscription stays "Awaiting payment"** → the webhook isn't reaching you: check the URL is public https and the secret matches; the Billing page also re-syncs from Razorpay after checkout.
- **Saved keys disappeared** → `APP_SECRET` changed. Restore the old value.
- **Poster has a yellow warning** → it fell back (e.g. AI image failed → used a stock photo). The message says why.
- **Render fails** → `npx hyperframes browser ensure`, or set `HYPERFRAMES_BROWSER_PATH`.
