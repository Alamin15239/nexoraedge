/* Request-scoped Prisma clients for Cloudflare D1.
   Local development falls back to better-sqlite3 only outside production. */
import { PrismaClient } from '@prisma/client'
import { PrismaD1 } from '@prisma/adapter-d1'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { createRequire } from 'node:module'

export function getDb(): PrismaClient {
  try {
    const { env } = getCloudflareContext()
    if (!env.DB) throw new Error('Cloudflare D1 binding "DB" is missing')
    return new PrismaClient({ adapter: new PrismaD1(env.DB as D1Database) })
  } catch (error) {
    // Never silently route production traffic to a local SQLite file.
    if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') throw error

    // Local Node.js development only.
    const req = createRequire(import.meta.url)
    const { PrismaBetterSQLite3 } = req('@prisma/adapter-better-sqlite3')
    return new PrismaClient({
      adapter: new PrismaBetterSQLite3({ url: 'file:./db/custom.db' }),
    })
  }
}
