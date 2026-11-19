/* Idempotent schema bootstrap for the static-sites feature.
   Only creates NEW tables (never alters existing ones), so it is safe to run
   on every request — no manual migration needed on an existing D1 database. */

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
}
