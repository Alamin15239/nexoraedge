/* Idempotent schema bootstrap for the static-sites feature.
   Creates NEW tables unconditionally and backfills a handful of later-added
   columns (column ADDs are wrapped, so "duplicate column" keeps it idempotent),
   which keeps it safe to run on every request — no manual migration needed on
   an existing D1 database. */

import type { PrismaClient } from "@prisma/client";

let ensured: Promise<void> | null = null;

export function ensureSitesSchema(db: PrismaClient): Promise<void> {
  ensured ??= run(db).catch((error) => {
    ensured = null; // allow retry on next request
    throw error;
  });
  return ensured;
}

async function run(db: PrismaClient) {
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "Site" (
       "id" TEXT NOT NULL PRIMARY KEY,
       "userId" TEXT NOT NULL,
       "subdomain" TEXT NOT NULL,
       "name" TEXT NOT NULL,
       "repoUrl" TEXT NOT NULL,
       "branch" TEXT NOT NULL DEFAULT 'main',
       "fileCount" INTEGER NOT NULL DEFAULT 0,
       "totalSize" INTEGER NOT NULL DEFAULT 0,
       "status" TEXT NOT NULL DEFAULT 'ACTIVE',
       "lastError" TEXT,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "updatedAt" DATETIME NOT NULL,
       CONSTRAINT "Site_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "SiteFile" (
       "id" TEXT NOT NULL PRIMARY KEY,
       "siteId" TEXT NOT NULL,
       "path" TEXT NOT NULL,
       "contentType" TEXT NOT NULL,
       "size" INTEGER NOT NULL,
       "data" TEXT NOT NULL,
       CONSTRAINT "SiteFile_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "Site_subdomain_key" ON "Site"("subdomain")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Site_userId_idx" ON "Site"("userId")`);
  await db.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "SiteFile_siteId_path_key" ON "SiteFile"("siteId", "path")`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "Deployment" (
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
     )`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "DeploymentLog" (
       "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
       "deploymentId" TEXT NOT NULL,
       "level" TEXT NOT NULL DEFAULT 'info',
       "message" TEXT NOT NULL,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "DeploymentLog_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "GithubToken" (
       "userId" TEXT NOT NULL PRIMARY KEY,
       "token" TEXT NOT NULL,
       "ghUser" TEXT NOT NULL,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "GithubToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "GithubInstallation" (
       "userId" TEXT NOT NULL PRIMARY KEY,
       "installationId" TEXT NOT NULL,
       "accountLogin" TEXT NOT NULL,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT "GithubInstallation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "GithubInstallation_installationId_key" ON "GithubInstallation"("installationId")`);
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "GithubAppConfig" (
       "id" TEXT NOT NULL PRIMARY KEY,
       "appId" TEXT NOT NULL,
       "slug" TEXT NOT NULL,
       "pem" TEXT NOT NULL,
       "clientId" TEXT,
       "clientSecret" TEXT,
       "webhookSecret" TEXT,
       "createdBy" TEXT,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
     )`
  );
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "GithubAppConfig_appId_key" ON "GithubAppConfig"("appId")`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "GithubAppConfig_slug_key" ON "GithubAppConfig"("slug")`);
  await addColumnIfMissing(db, `ALTER TABLE "GithubAppConfig" ADD COLUMN "createdBy" TEXT`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Deployment_userId_idx" ON "Deployment"("userId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Deployment_siteId_idx" ON "Deployment"("siteId")`);
  await db.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "DeploymentLog_deploymentId_idx" ON "DeploymentLog"("deploymentId")`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "SiteDomain" (
       "id" TEXT NOT NULL PRIMARY KEY,
       "siteId" TEXT NOT NULL,
       "userId" TEXT NOT NULL,
       "domain" TEXT NOT NULL,
       "status" TEXT NOT NULL DEFAULT 'PENDING',
       "verificationToken" TEXT NOT NULL,
       "recordType" TEXT,
       "dnsError" TEXT,
       "lastCheckedAt" DATETIME,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "updatedAt" DATETIME NOT NULL,
       CONSTRAINT "SiteDomain_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "SiteEnvVar" (
       "id" TEXT NOT NULL PRIMARY KEY,
       "siteId" TEXT NOT NULL,
       "key" TEXT NOT NULL,
       "value" TEXT NOT NULL,
       "isSecret" BOOLEAN NOT NULL DEFAULT false,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "updatedAt" DATETIME NOT NULL,
       CONSTRAINT "SiteEnvVar_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
     )`
  );
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "SiteDomain_domain_key" ON "SiteDomain"("domain")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SiteDomain_siteId_idx" ON "SiteDomain"("siteId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SiteDomain_userId_idx" ON "SiteDomain"("userId")`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "SiteEnvVar_siteId_key_key" ON "SiteEnvVar"("siteId", "key")`);

  // OCI container builds (0004_oci_builds.sql): backfill the image columns on
  // databases created before that migration. SQLite throws "duplicate column
  // name" once they exist — that is the idempotency signal here.
  await addColumnIfMissing(db, `ALTER TABLE "Deployment" ADD COLUMN "imageRef" TEXT`);
  await addColumnIfMissing(db, `ALTER TABLE "Deployment" ADD COLUMN "imageDigest" TEXT`);

  // Container runtime (0005_container_runtime.sql): per-site runtime columns.
  await addColumnIfMissing(db, `ALTER TABLE "Site" ADD COLUMN "runtime" TEXT NOT NULL DEFAULT 'STATIC'`);
  await addColumnIfMissing(db, `ALTER TABLE "Site" ADD COLUMN "runtimeState" TEXT`);
  await addColumnIfMissing(db, `ALTER TABLE "Site" ADD COLUMN "lastRequestAt" DATETIME`);
  await addColumnIfMissing(db, `ALTER TABLE "Site" ADD COLUMN "awsTargetGroupArn" TEXT`);
  await addColumnIfMissing(db, `ALTER TABLE "Site" ADD COLUMN "awsRuleArn" TEXT`);
  await addColumnIfMissing(db, `ALTER TABLE "Site" ADD COLUMN "awsTaskArn" TEXT`);
}

async function addColumnIfMissing(db: PrismaClient, sql: string): Promise<void> {
  try {
    await db.$executeRawUnsafe(sql);
  } catch {
    // column already exists — expected on every run after the first
  }
}
