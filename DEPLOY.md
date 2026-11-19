# Deploy NexoraEdge on Cloudflare Workers — $0/month

Free stack: **GitHub** (code) + **Cloudflare Workers** (hosting) + **Cloudflare D1** (database) + **Cloudflare DNS** (you already have it). Free plan allows commercial use, no credit card, 100k requests/day.

> Architecture: the Next.js app runs on Workers via the official OpenNext adapter (`@opennextjs/cloudflare`). The database is Cloudflare D1 (SQLite-compatible) accessed through Prisma's D1 driver adapter. Local development keeps using a SQLite file with `next dev` — no Cloudflare account needed for local work.

---

## Step 1 — Create the D1 database

1. Cloudflare dashboard → **Storage & Databases → D1 SQL Database → Create**
2. Name: `nexoraedge-db` (location: auto)
3. Copy the **Database ID** (a UUID) and send it to me, or edit `wrangler.jsonc` yourself:
   replace `PASTE_YOUR_D1_DATABASE_ID` with it.

## Step 2 — Fix the Workers build settings

Your Workers project (`nexoraedge`) → **Settings → Build**:

| Setting | Value |
|---|---|
| Build command | `bun run build:cf` |
| Deploy command | `npx wrangler deploy` |

Once the D1 ID is in `wrangler.jsonc` and pushed, the build deploys automatically on every push to `main`.

## Step 3 — Create the tables + admin account

1. (Recommended) set your own admin password first, on your machine:
   `ADMIN_PASSWORD="Use-A-unique-password-at-least-16-chars" node scripts/gen-d1-seed.js`
   (regenerates `d1-seed.sql`; the generator requires a unique password of at least 16 characters and has no default credential).
2. Dashboard → **nexoraedge-db → Console**:
   - paste the full contents of `d1-schema.sql` → Run
   - paste the full contents of `d1-seed.sql` → Run (admin with your custom password + 4 demo customers + 10 demo orders; run only on a fresh database)

## Step 4 — Add the AUTH_SECRET

Dashboard → **Workers → nexoraedge → Settings → Variables and Secrets → Add**:

| Type | Name | Value |
|---|---|---|
| Secret | `AUTH_SECRET` | output of `openssl rand -hex 32` (any long random string) |

## Step 5 — Connect nexoraedge.digital

Dashboard → **Workers → nexoraedge → Settings → Domains & Routes → Add → Custom domain**:

- add `nexoraedge.digital`
- add `www.nexoraedge.digital`

Because the zone is already on this Cloudflare account, records are created automatically. HTTPS is instant.

Done — live at https://nexoraedge.digital.

---

## Free-tier reality check

| Thing | Limit on free plan |
|---|---|
| Workers | 100,000 requests/day, 10 ms CPU per request (plenty at launch) |
| D1 | 5 GB storage, 5M row reads/day, 100k row writes/day |
| Commercial use | **allowed on Cloudflare free plan** |
| Custom domains | included |

## Local development

```bash
npm install          # or bun install
npm run db:push      # create local SQLite tables (db/custom.db)
bun scripts/seed.ts  # optional demo data
npm run dev          # http://localhost:3000
```

Test the exact production runtime locally: `npm run build:cf && npm run preview:cf` → http://localhost:8787 (uses a local copy of D1; run `npx wrangler d1 execute DB --local --file d1-schema.sql --file d1-seed.sql` once to fill it).

## Troubleshooting

- **Build fails with "D1 database … not found"** → the `database_id` in `wrangler.jsonc` is wrong or still a placeholder; compare it with the D1 console.
- **500 on login/checkout** → Worker **Logs** tab; almost always missing `AUTH_SECRET` or tables not created (Step 3).
- **"Inconsistent column data" on DateTime fields** → the generator block in `prisma/schema.prisma` must keep `engineType = "client"`; the classic WASM engine cannot read ISO datetimes through the D1 adapter.
- **"Interactive transactions are not supported"** → don't reintroduce `db.$transaction` — D1 can't run them; the checkout code uses sequential writes on purpose.
- **After changing env vars** → redeploy (push anything, or Retry deployment).

## Later upgrades

- Real payments: Stripe Checkout (replaces the mock payment step).
- Real domain registrations: Cloudflare Registrar API.
- If traffic outgrows the free tier: Workers Paid ($5/mo) — still far cheaper than a VPS.
