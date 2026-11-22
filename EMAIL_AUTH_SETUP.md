# NexoraEdge — Vercel and PostgreSQL setup

## Runtime

- Vercel framework: Next.js
- Node.js: 22.x
- Database: managed PostgreSQL
- Prisma migrations are versioned under `prisma/migrations`.

## Required Vercel environment variables

Configure these for Production, Preview, and Development as appropriate:

- `DATABASE_URL`: PostgreSQL connection string. Use the provider's pooled connection URL for serverless application traffic. Keep credentials private.
- `AUTH_SECRET`: at least 32 characters of cryptographically random data. It signs session cookies and derives the authenticated-encryption key for stored GitHub credentials and secret site environment variables. Keep it stable and backed up; rotating it without re-encrypting stored credentials will make those credentials unreadable.

Required for account activation and password recovery:

- `RESEND_API_KEY`: a server-side Resend API key.
- `RESEND_FROM_EMAIL`: a sender address on a domain verified by Resend, for example `NexoraEdge <noreply@nexoraedge.digital>`.

Without both variables, registration can create an unverified account but cannot deliver the verification link; password recovery is also unavailable. Add both as encrypted Vercel environment variables for Production, Preview, and Development as needed. Never expose them to browser code or commit them to GitHub.

## Stored credentials and build secrets

GitHub personal access tokens, GitHub App private credentials, and site environment variables marked secret are encrypted in PostgreSQL using AES-256-GCM. Existing plaintext values are migrated to encrypted storage when the corresponding credential is next read or used. The encryption key is derived from `AUTH_SECRET`; keep that value stable and retain a secure backup.

**Important limitation:** secret site environment variables are not currently forwarded to GitHub Actions builds. GitHub Actions `workflow_dispatch` inputs are visible in repository run metadata, so NexoraEdge deliberately blocks a remote build when a site has secret variables rather than exposing those values. A repository-secret delivery integration is required before secret-dependent builds can be enabled.

## Provision and migrate the database

1. Create a managed PostgreSQL database (for example, Neon, Supabase, or another PostgreSQL provider).
2. Add its pooled connection URL as `DATABASE_URL` in Vercel.
3. The production Vercel build runs the guarded Prisma migration script against `DATABASE_URL_UNPOOLED`; confirm the build log reports a successful migration check before sending production traffic.
4. Generate a strong `AUTH_SECRET` and configure it in Vercel.
5. Add the Resend variables above, then redeploy. Test verification and password reset using a non-owner test account.

For local development, copy `.env.example` to `.env.local`, set a PostgreSQL URL, then run `npm install`, `npm run db:migrate`, and `npm run dev`.

## Existing SQLite data

This migration creates the PostgreSQL schema; it does not copy records from an existing SQLite database. Export/import existing users, orders, invoices, sites, deployment history, GitHub installations, and encrypted credentials before switching production traffic. Do not run a destructive reset against a database containing customer data.

## Database operations

- `npm run db:generate`: generate the Prisma client.
- `npm run db:migrate`: create/apply a development migration.
- `npm run db:migrate:deploy`: apply committed migrations in deployment/production environments.
- `npm run db:push`: synchronize a development schema without creating a migration.

Do not run database DDL from application requests. Vercel functions are ephemeral; the application uses a small per-instance PostgreSQL connection pool.
