# Nexora Product and Engineering Roadmap

## Product direction

Nexora is a provider-neutral hosting control panel. Customers manage websites, deployments, domains, subscriptions, and support from Nexora; they should not need a Vercel dashboard or account.

- **Launch hosting:** managed application hosting using Vercel as the first deployment provider.
- **Later hosting:** traditional PHP, WordPress, database, and file hosting on rented Linux nodes.
- **Control plane:** Nexora Next.js application and PostgreSQL database.
- **Database:** Neon PostgreSQL, with a deliberate migration plan for existing customer records.
- **Provider boundaries:** keep provider credentials server-side and expose a stable internal hosting-provider interface.
- **Provider scope:** keep integrations limited to the selected application-hosting platform and isolate provider-specific behavior behind internal services.

## Current verified status (2026-11-22)

- AWS- and Cloudflare-specific application code/configuration have been removed from the audited application and deployment surfaces; continue checking for stragglers before launch.
- `package-lock.json` is committed on `main`; GitHub Actions clean install, encrypted-credential tests, remote-build workflow/OIDC tests, static-site security tests, TypeScript type-check, and the full Next.js production build pass on commit `d2efaa259da37c940b4d2074407752d9be347c95`.
- The custom domains `nexoraedge.digital` and `www.nexoraedge.digital` are verified in Vercel and currently alias to a READY production deployment built from older commit `15895cc95bb47c054024682f2076feab47ddef92`. They have not yet been moved to the latest `main` commit.
- A production deployment of a later commit previously failed during Next.js type-checking due to a BigInt literal in a test script. That source issue is fixed and the current CI production build passes.
- A new production deployment for the current `main` commit is blocked by Vercel's free-tier daily deployment quota (HTTP 402, `api-deployments-free-per-day`). Do not claim the current commit is deployed; retry only after quota reset or after the account owner resolves the Vercel plan limit.
- The last successful production build verified Prisma migration history and reported no pending migrations. No destructive database operation was run.
- `AUTH_SECRET` and Neon database variables are configured in Vercel. `RESEND_API_KEY` and `RESEND_FROM_EMAIL` are not configured, so account verification and password-reset delivery are not ready for customer use.
- Remote builds remain blocked when site environment variables are configured until secure secret delivery is implemented and tested.
- Paid checkout/payment activation remains on hold; do not enable it as part of unrelated work.

## Delivery phases

### 1. Restore a reliable Vercel deployment
- Fix unavailable npm dependency versions and keep package metadata consistent.
- Verify Vercel build logs, Node.js runtime, and the Next.js build.
- Add a reproducible dependency lockfile after the dependency set is validated. **Done:** `package-lock.json` committed and CI runs `npm ci` with the repository's peer-dependency resolution mode.
- Confirm a successful deployment before treating the app as launchable. **Done:** production deployment is READY; application smoke checks remain outstanding.

**Exit criteria:** production deployment reaches READY; application smoke checks pass.

### 2. Stabilize PostgreSQL and data safety
- Audit Prisma models against every API route and UI workflow.
- Validate migrations against a clean PostgreSQL database.
- Verify required environment variables without committing secrets.
- Plan and test any SQLite-to-PostgreSQL data migration before moving customer traffic.
- Never run destructive resets against production data.

**Exit criteria:** migrations are repeatable, tenant data is preserved, and core account flows pass.

### 3. Establish provider-neutral hosting
- Define a shared provider contract for site creation, deployment, status, domains, and rollback.
- Implement the Vercel provider behind server-side credentials.
- Keep customer/site ownership and provider resource IDs in Nexora's database.
- Design the Linux provider adapter without requiring Linux nodes at launch.

**Exit criteria:** UI and business logic call Nexora services, not provider-specific APIs directly.

### 4. Deliver customer deployment management
- Connect GitHub first; add GitLab and Bitbucket where supported.
- Persist deployment history, commit metadata, URLs, status transitions, and sanitized logs.
- Ingest signed provider webhooks with idempotency and reconcile missed events.
- Add preview/production history, redeploy, cancel, and rollback.
- Add custom-domain verification and SSL status.

**Exit criteria:** a customer can deploy and troubleshoot entirely inside Nexora.

### 5. Complete commercial workflows
- Audit plans, checkout, subscription state, invoices, and payment verification.
- Separate payment confirmation from provisioning.
- Use idempotent provisioning jobs and auditable state transitions.
- Do not allocate paid infrastructure merely because an account registered.

**Exit criteria:** only verified active subscriptions provision paid services.

### 6. Add traditional Linux hosting
- Add rented Linux nodes through a separate provider adapter.
- Use least-privilege node enrollment and isolated workload execution.
- Add PHP version selection, WordPress workflows, databases, file management/SFTP, domains, SSL, backups, and resource quotas.
- Keep node credentials and privileged operations out of customer-facing APIs.

**Exit criteria:** Linux-hosted services coexist with managed app hosting in the same customer panel.

### 7. Production acceptance
- Enforce tenant isolation and role-based access.
- Protect secrets and validate webhook signatures.
- Test backup restore, rollback, failed provisioning, and provider outages.
- Add structured logs, metrics, alerts, rate limits, and security checks.
- Complete end-to-end checks for registration, purchase, deployment, domains, and support.

**Exit criteria:** security, recovery, and operational checks pass before public customer launch.

## Immediate execution queue

1. Run production smoke checks for registration, sign-in, account access, site creation, and deployment status.
2. Audit Prisma schema, migrations, tenant isolation, and PostgreSQL-dependent application code without destructive database changes.
3. Implement and test the Vercel deployment lifecycle in Nexora's customer panel, including status reconciliation, cancellation, previews, domains, and rollback.
4. Design and test secure, short-lived remote-build environment-variable delivery; keep builds with configured variables blocked until complete.
5. Verify email verification and password-reset delivery once a supported email provider is configured.
6. Keep paid checkout and payment activation on hold until explicitly resumed and a real payment-verification flow is implemented.

## Working rules

- Make changes on the existing `main` branch unless explicitly instructed otherwise.
- Prefer consolidated implementation batches and focused tests.
- Preserve customer data; do not run destructive resets as a shortcut.
- Do not expose provider credentials or customer data across tenants.
- Report build and deployment status only after checking the actual provider result.
