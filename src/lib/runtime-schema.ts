import type { PrismaClient } from "@prisma/client";

/**
 * Additive D1 bootstrap for the container runtime control plane.
 * No existing table or column is altered. Runtime execution remains disabled
 * until a node is enrolled and the production acceptance gates are complete.
 */
export async function ensureRuntimeSchema(db: PrismaClient): Promise<void> {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RuntimeNode" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "name" TEXT NOT NULL,
      "region" TEXT NOT NULL DEFAULT 'unknown',
      "status" TEXT NOT NULL DEFAULT 'PENDING',
      "publicKey" TEXT NOT NULL,
      "keyId" TEXT NOT NULL,
      "cpuCores" INTEGER NOT NULL DEFAULT 0,
      "memoryMb" INTEGER NOT NULL DEFAULT 0,
      "diskGb" INTEGER NOT NULL DEFAULT 0,
      "reservedCpuCores" INTEGER NOT NULL DEFAULT 0,
      "reservedMemoryMb" INTEGER NOT NULL DEFAULT 0,
      "reservedDiskGb" INTEGER NOT NULL DEFAULT 0,
      "lastHeartbeatAt" DATETIME,
      "lastError" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL
    )
  `);
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RuntimeWorkload" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "siteId" TEXT NOT NULL,
      "deploymentId" TEXT NOT NULL,
      "nodeId" TEXT,
      "runtime" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'QUEUED',
      "imageDigest" TEXT,
      "imageReference" TEXT,
      "internalPort" INTEGER,
      "cpuMillicores" INTEGER NOT NULL,
      "memoryMb" INTEGER NOT NULL,
      "diskMb" INTEGER NOT NULL,
      "pidsLimit" INTEGER NOT NULL DEFAULT 128,
      "healthPath" TEXT NOT NULL DEFAULT '/',
      "healthStatus" TEXT NOT NULL DEFAULT 'UNKNOWN',
      "lastHealthAt" DATETIME,
      "failureReason" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL,
      "startedAt" DATETIME,
      "stoppedAt" DATETIME,
      CONSTRAINT "RuntimeWorkload_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "RuntimeWorkload_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "RuntimeWorkload_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "RuntimeNode" ("id") ON DELETE SET NULL ON UPDATE CASCADE
    )
  `);
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RuntimeEvent" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "workloadId" TEXT NOT NULL,
      "level" TEXT NOT NULL DEFAULT 'info',
      "eventType" TEXT NOT NULL,
      "message" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "RuntimeEvent_workloadId_fkey" FOREIGN KEY ("workloadId") REFERENCES "RuntimeWorkload" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )
  `);
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RuntimeAllocation" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "nodeId" TEXT NOT NULL,
      "workloadId" TEXT NOT NULL,
      "cpuMillicores" INTEGER NOT NULL,
      "memoryMb" INTEGER NOT NULL,
      "diskMb" INTEGER NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'RESERVED',
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "releasedAt" DATETIME,
      CONSTRAINT "RuntimeAllocation_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "RuntimeNode" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "RuntimeAllocation_workloadId_fkey" FOREIGN KEY ("workloadId") REFERENCES "RuntimeWorkload" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )
  `);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "RuntimeNode_keyId_key" ON "RuntimeNode"("keyId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RuntimeNode_status_region_idx" ON "RuntimeNode"("status", "region")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RuntimeWorkload_siteId_status_idx" ON "RuntimeWorkload"("siteId", "status")`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "RuntimeWorkload_deploymentId_key" ON "RuntimeWorkload"("deploymentId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RuntimeWorkload_nodeId_status_idx" ON "RuntimeWorkload"("nodeId", "status")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RuntimeEvent_workloadId_createdAt_idx" ON "RuntimeEvent"("workloadId", "createdAt")`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "RuntimeAllocation_workloadId_key" ON "RuntimeAllocation"("workloadId")`);
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RuntimeAllocation_nodeId_status_idx" ON "RuntimeAllocation"("nodeId", "status")`);
}
