# NexoraEdge — Vercel and PostgreSQL setup

## Runtime

- Vercel framework: Next.js
- Node.js: 22.x
- Database: managed PostgreSQL
- Prisma migrations are versioned under `prisma/migrations`.

## Required Vercel environment variables

Configure these for Production, Preview, and Development as appropriate:

- `DATABASE_URL`: PostgreSQL connection string. Use the provider's pooled connection URL for serverless application traffic. Keep credentials private.
- `AUTH_SECRET`: long random secret used to sign session cookies.

Optional email delivery:

- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`: a sender address verified by your email provider.

## Provision and migrate the database

1. Create a managed PostgreSQL database (for example, Neon, Supabase, or another PostgreSQL provider).
2. Add its pooled connection URL as `DATABASE_URL` in Vercel.
3. Run `npm run db:migrate:deploy` against that database before sending production traffic.
4. Generate a strong `AUTH_SECRET` and configure it in Vercel.
5. Redeploy after the environment variables and migration are ready.

For local development, copy `.env.example` to `.env.local`, set a PostgreSQL URL, then run `npm install`, `npm run db:migrate`, and `npm run dev`.

## Existing SQLite data

This migration creates the PostgreSQL schema; it does not copy records from an existing SQLite database. Export/import existing users, orders, invoices, sites, deployment history, GitHub installations, and encrypted credentials before switching production traffic. Do not run a destructive reset against a database containing customer data.

## Database operations

- `npm run db:generate`: generate the Prisma client.
- `npm run db:migrate`: create/apply a development migration.
- `npm run db:migrate:deploy`: apply committed migrations in deployment/production environments.
- `npm run db:push`: synchronize a development schema without creating a migration.

Do not run database DDL from application requests. Vercel functions are ephemeral; the application uses a small per-instance PostgreSQL connection pool.
