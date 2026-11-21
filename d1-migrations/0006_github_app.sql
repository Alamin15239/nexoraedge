-- 0006_github_app.sql — GitHub App installation records (Vercel-style flow:
-- "Install the NexoraEdge GitHub App → pick repos → deploy", no PAT needed).
--
-- Apply ONCE via the Cloudflare dashboard → D1 → nexoraedge-db → Console
-- (or: npx wrangler d1 execute DB --remote --file ./d1-migrations/0006_github_app.sql).
-- "duplicate column/table" errors mean it is already applied; the runtime
-- bootstrap in src/lib/sites-schema.ts also self-heals this table.

CREATE TABLE IF NOT EXISTS "GithubInstallation" (
  "userId" TEXT NOT NULL PRIMARY KEY,
  "installationId" TEXT NOT NULL,
  "accountLogin" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GithubInstallation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "GithubInstallation_installationId_key" ON "GithubInstallation"("installationId");
