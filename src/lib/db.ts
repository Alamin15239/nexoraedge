/* Global Prisma client with dual runtime support:
   - Cloudflare Workers (production): D1 binding via @prisma/adapter-d1
   - Node.js (local dev / sandbox): SQLite file via @prisma/adapter-better-sqlite3
   getCloudflareContext() throws when not running inside OpenNext on Workers,
   which is the signal to fall back to the local SQLite adapter. */
import { PrismaClient } from '@prisma/client'
import { PrismaD1 } from '@prisma/adapter-d1'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { createRequire } from 'node:module'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

function makeClient(): PrismaClient {
  try {
    const { env } = getCloudflareContext()
    return new PrismaClient({ adapter: new PrismaD1(env.DB as D1Database) })
  } catch {
    // Local Node.js development — better-sqlite3 is a native module and is
    // never loaded on Workers (this branch is unreachable there).
    const req = createRequire(import.meta.url)
    const { PrismaBetterSQLite3 } = req('@prisma/adapter-better-sqlite3')
    return new PrismaClient({
      adapter: new PrismaBetterSQLite3({ url: 'file:./db/custom.db' }),
      log: ['query'],
    })
  }
}

export const db = globalForPrisma.prisma ?? makeClient()

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
