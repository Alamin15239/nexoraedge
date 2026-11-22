import type { PrismaClient } from "@prisma/client";

/**
 * Kept as a compatibility shim for existing route callers.
 * Database structure is managed exclusively through versioned Prisma
 * migrations; never execute ad-hoc DDL from a serverless request.
 */
export function ensureSitesSchema(_db: PrismaClient): Promise<void> {
  return Promise.resolve();
}
