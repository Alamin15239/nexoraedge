-- Static site hosting: Site + SiteFile tables (idempotent, safe to re-run).
CREATE TABLE IF NOT EXISTS "Site" (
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
);
CREATE TABLE IF NOT EXISTS "SiteFile" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "siteId" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "data" TEXT NOT NULL,
  CONSTRAINT "SiteFile_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "Site_subdomain_key" ON "Site"("subdomain");
CREATE INDEX IF NOT EXISTS "Site_userId_idx" ON "Site"("userId");
CREATE UNIQUE INDEX IF NOT EXISTS "SiteFile_siteId_path_key" ON "SiteFile"("siteId", "path");
