import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";

type PrismaGlobal = typeof globalThis & {
  nexoraPrisma?: PrismaClient;
  nexoraPgPool?: Pool;
};

const prismaGlobal = globalThis as PrismaGlobal;

export function getDb(): PrismaClient {
  if (!prismaGlobal.nexoraPrisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL must be configured with a PostgreSQL connection string");
    }

    const pool = prismaGlobal.nexoraPgPool ??= new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });

    prismaGlobal.nexoraPrisma = new PrismaClient({
      adapter: new PrismaPg(pool),
    });
  }

  return prismaGlobal.nexoraPrisma;
}
