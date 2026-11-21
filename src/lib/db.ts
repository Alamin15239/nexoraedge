/* SQLite database (better-sqlite3 driver adapter) — the platform's single
   database, on AWS EC2 and in local development alike.

   Singleton: one better-sqlite3 handle per process (SQLite prefers a single
   writer; the file lives on the persistent EBS volume). */
import { PrismaClient } from '@prisma/client'
import { PrismaBetterSQLite3 } from '@prisma/adapter-better-sqlite3'

let db: PrismaClient | null = null

export function getDb(): PrismaClient {
  db ??= new PrismaClient({
    adapter: new PrismaBetterSQLite3({
      // EC2: file:/opt/nexoraedge/data/nexora.db (via .env) · local dev: ./db/custom.db
      url: process.env.DATABASE_URL ?? 'file:./db/custom.db',
    }),
  }) as PrismaClient
  return db
}

