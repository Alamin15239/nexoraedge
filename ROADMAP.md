# Nexora Product and Engineering Roadmap

## Product direction

Nexora is a provider-neutral hosting control panel. Customers manage websites, deployments, domains, subscriptions, and support from Nexora; they should not need a Vercel dashboard or account.

- **Launch hosting:** managed application hosting using Vercel as the first deployment provider.
- **Later hosting:** traditional PHP, WordPress, database, and file hosting on rented Linux nodes.
- **Control plane:** Nexora Next.js application and PostgreSQL database.
- **Database:** Neon PostgreSQL, with a deliberate migration plan for existing customer records.
- **Provider boundaries:** keep provider credentials server-side and expose a stable internal hosting-provider interface.
- **Provider scope:** keep integrations limited to the selected application-hosting platform and isolate provider-specific behavior behind internal services.

## Delivery phases

### 1. Restore a reliable Vercel deployment
- Fix unavailable npm dependency versions and keep package metadata consistent.
- Verify Vercel build logs, Node.js runtime, and the Next.js build.
- Add a reproducible dependency lockfile after the dependency set is validated.
- Confirm a successful deployment before treating the app as launchable.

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

1. Resolve the current npm install failure in Vercel.
2. Run a full dependency/build audit and add a lockfile.
3. Audit Prisma schema, migrations, and PostgreSQL-dependent application code.
4. Verify provider-neutral application boundaries and remove obsolete infrastructure assumptions.
5. Implement and test the Vercel deployment lifecycle in Nexora's customer panel.

## Working rules

- Make changes on the existing `main` branch unless explicitly instructed otherwise.
- Prefer consolidated implementation batches and focused tests.
- Preserve customer data; do not run destructive resets as a shortcut.
- Do not expose provider credentials or customer data across tenants.
- Report build and deployment status only after checking the actual provider result.
