# NexoraEdge — email authentication setup

Configure these environment variables in the application hosting environment:

- `RESEND_API_KEY`: your Resend API key.
- `RESEND_FROM_EMAIL`: a sender verified in Resend, e.g. `NexoraEdge <no-reply@nexoraedge.digital>`.
- `AUTH_SECRET`: a long, random secret used to sign sessions.

The sending domain must be verified in Resend before using its address as the sender. Redeploy the application after changing environment variables.

## Database setup

Run the Prisma migrations or the project's database initialization process against the configured `DATABASE_URL`. Do not use the retired platform-specific SQL migration files.

## User flows

- Signup sends a 24-hour email-verification link. No session is issued until verified.
- Sign-in blocks unverified accounts and offers resend verification.
- Verification links are one-time-use.
- Password reset links expire after one hour and are one-time-use.
- Password reset increments the session version, invalidating existing sessions.
