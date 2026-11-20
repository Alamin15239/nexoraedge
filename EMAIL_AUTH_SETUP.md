# NexoraEdge — email authentication setup

The Worker uses Resend for transactional email.

## Cloudflare Worker secrets and variables

Set these on **Workers & Pages → nexoraedge → Settings → Variables and Secrets**:

- Secret `RESEND_API_KEY`: your Resend API key.
- Variable `RESEND_FROM_EMAIL`: a sender verified in Resend, e.g. `NexoraEdge <no-reply@nexoraedge.digital>`.
- Keep `AUTH_SECRET` configured.

The sending domain must be verified in Resend before using its address as the sender. After changing Worker secrets or variables, redeploy.

## Apply the D1 migration (existing production database)

In **Cloudflare → Storage & databases → D1 → nexoraedge-db → Console**, run the contents of:

`d1-migrations/0001_email_auth.sql`

Run it exactly once. It adds `emailVerifiedAt`, `sessionVersion`, and the `AuthToken` table without deleting existing users or orders. Existing users start unverified and can request a verification email from the sign-in dialog.

For a brand-new database, use the updated `d1-schema.sql` instead of the migration.

## User flows

- Signup sends a 24-hour email-verification link. No session is issued until verified.
- Sign-in blocks unverified accounts and offers resend verification.
- Verification links are one-time-use.
- Password reset links expire after one hour and are one-time-use.
- Password reset increments the session version, invalidating existing sessions.
