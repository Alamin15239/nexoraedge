-- 0007_github_app_config.sql — the platform's GitHub App credentials, created
-- AUTOMATICALLY via GitHub's manifest flow (first "Install" click on the
-- dashboard creates the app on GitHub and POSTs the credentials back here).
--
-- Apply ONCE via the Cloudflare dashboard → D1 → nexoraedge-db → Console
-- (or: npx wrangler d1 execute DB --remote --file ./d1-migrations/0007_github_app_config.sql).
-- "duplicate table" errors mean it is already applied; the runtime bootstrap
-- in src/lib/sites-schema.ts also self-heals this table.

CREATE TABLE IF NOT EXISTS "GithubAppConfig" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "appId" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "pem" TEXT NOT NULL,
  "clientId" TEXT,
  "clientSecret" TEXT,
  "webhookSecret" TEXT,
  "createdBy" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "GithubAppConfig_appId_key" ON "GithubAppConfig"("appId");
CREATE UNIQUE INDEX IF NOT EXISTS "GithubAppConfig_slug_key" ON "GithubAppConfig"("slug");
