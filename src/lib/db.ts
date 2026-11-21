/* SQLite database (better-sqlite3 driver adapter) — the platform's single
   database, in production and local development alike.

   Singleton: one better-sqlite3 handle per process (SQLite prefers a single
   writer; the file must live on persistent storage in production). */
import { PrismaClient } from '@prisma/client'
import { PrismaBetterSQLite3 } from '@prisma/adapter-better-sqlite3'

let db: PrismaClient | null = null

export function getDb(): PrismaClient {
  db ??= new PrismaClient({
    adapter: new PrismaBetterSQLite3({
      // Production and local development both use DATABASE_URL.
      url: process.env.DATABASE_URL ?? 'file:./db/custom.db',
    }),
  }) as PrismaClient
  return db
}

