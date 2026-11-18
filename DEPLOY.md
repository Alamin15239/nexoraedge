# Deploy NexoraEdge for $0/month

Free stack: **GitHub** (code) + **Vercel** (hosting) + **Neon** (Postgres database) + **Cloudflare** (DNS you already have). No credit card required for any of the three services.

> How the app was adapted: local development keeps SQLite (`prisma/schema.prisma`), production uses PostgreSQL (`prisma/schema.postgres.prisma`). Same models, only the provider differs. `vercel.json` makes Vercel generate the Prisma client from the Postgres schema at build time.

---

## Step 1 — Push the code to GitHub

The `.env` file (secrets), local database and sandbox artifacts are already excluded from git. Do NOT add them back.

```bash
# from the project root
git remote add origin https://github.com/<your-username>/nexoraedge.git
git push -u origin main
```

(Create the empty repo on github.com first — "Private" is fine.)

## Step 2 — Create the free Neon database

1. Sign up at [neon.tech](https://neon.tech) (free plan, no card).
2. Create a project, e.g. `nexoraedge`.
3. Copy the connection string — click **Connect** and choose the **pooled** string (it contains `-pooler` in the host). It looks like:
   `postgresql://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require`

## Step 3 — Create tables + admin account (one-time, from your machine)

```bash
DATABASE_URL="postgresql://...pooler.../neondb?sslmode=require" \
ADMIN_PASSWORD="ChooseAStrongPassword123!" \
npm run db:pg:setup
```

- `ADMIN_PASSWORD` — password for `admin@nexoraedge.digital` on production (default if omitted: `NexoraAdmin2026!` — change it).
- Demo data: 4 fake customers + 10 orders are seeded so the admin dashboard is not empty. To seed production clean, add `SEED_DEMO=false` to the command above.
- The script regenerates the SQLite client afterwards, so local dev keeps working.

## Step 4 — Deploy on Vercel

1. Go to [vercel.com](https://vercel.com) → **Sign in with GitHub** → **Add New Project** → import the `nexoraedge` repo.
2. Before clicking Deploy, open **Environment Variables** and add:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | the Neon **pooled** connection string from Step 2 |
   | `AUTH_SECRET` | output of `openssl rand -hex 32` (any random 32+ char string) |

3. Click **Deploy**. Every future `git push` to `main` redeploys automatically.

## Step 5 — Connect nexoraedge.digital (Cloudflare)

1. In Vercel: **Project → Settings → Domains → Add** → enter `nexoraedge.digital` and `www.nexoraedge.digital`. Vercel will show the exact DNS records to add (usually a `CNAME` for `@` and `www` pointing to `cname.vercel-dns.com`).
2. In Cloudflare → **nexoraedge.digital → DNS**:
   - Add `CNAME` `@` → `cname.vercel-dns.com`
   - Add `CNAME` `www` → `cname.vercel-dns.com`
   - Remove any old A/CNAME records for `@` / `www` that would conflict.
3. Cloudflare → **SSL/TLS → Overview**: set mode to **Full** (not Flexible) to avoid redirect loops.
4. Tip: while Vercel validates the domain, set the two CNAME records to **DNS only (gray cloud)**. Once Vercel shows "Valid Configuration" you can turn the orange-cloud proxy on if you want.

HTTPS is automatic. Done — your site is live at https://nexoraedge.digital.

---

## Free-tier reality check

| Thing | Limit on free plans |
|---|---|
| Vercel Hobby | ~100 GB bandwidth/mo, custom domains included, **ToS says non-commercial** — fine to launch on; move to Pro ($20/mo) or a VPS once the business earns money |
| Neon free | 0.5 GB storage (years of orders), DB pauses after ~5 min idle — first visitor after a pause waits ~1 second extra |
| Vercel + Cloudflare proxy | supported, just keep SSL mode on **Full** |

## Troubleshooting

- **Build fails on Vercel** → check Environment Variables are set *before* the first deploy; the build log shows the exact step.
- **500 on login/checkout** → Vercel dashboard → **Logs**; almost always a wrong `DATABASE_URL` (use the pooled string) or missing `AUTH_SECRET`.
- **Domain shows SSL error** → Cloudflare SSL mode is Flexible; switch to Full.
- **Want to reseed production?** run Step 3 again (it skips existing data).

## Later upgrades (when revenue starts)

- Real payments: Stripe Checkout (replaces the mock payment step).
- Real domain registrations: Cloudflare Registrar API (replaces the mock availability/pricing).
- Bigger scale: Vercel Pro or a $5 VPS (code already runs standalone on any Node box).
