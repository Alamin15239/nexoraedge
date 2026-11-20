-- Vercel-style deployments: one row per deploy attempt + streaming logs.
-- Also applied automatically at runtime by ensureSitesSchema() (idempotent).

CREATE TABLE IF NOT EXISTS "Deployment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "repo" TEXT NOT NULL,
  "repoUrl" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "commitSha" TEXT,
  "commitMessage" TEXT,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "error" TEXT,
  "fileCount" INTEGER NOT NULL DEFAULT 0,
  "totalSize" INTEGER NOT NULL DEFAULT 0,
  "warnings" TEXT NOT NULL DEFAULT '',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  "finishedAt" DATETIME,
  CONSTRAINT "Deployment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Deployment_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "DeploymentLog" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "deploymentId" TEXT NOT NULL,
  "level" TEXT NOT NULL DEFAULT 'info',
  "message" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeploymentLog_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "GithubToken" (
  "userId" TEXT NOT NULL PRIMARY KEY,
  "token" TEXT NOT NULL,
  "ghUser" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GithubToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "Deployment_userId_idx" ON "Deployment"("userId");
CREATE INDEX IF NOT EXISTS "Deployment_siteId_idx" ON "Deployment"("siteId");
CREATE INDEX IF NOT EXISTS "DeploymentLog_deploymentId_idx" ON "DeploymentLog"("deploymentId");
