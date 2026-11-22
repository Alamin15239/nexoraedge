import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "@prisma/client";

type PrismaGlobal = typeof globalThis & {
  nexoraPrisma?: PrismaClient;
};

const prismaGlobal = globalThis as PrismaGlobal;

export function getDb(): PrismaClient {
  if (!prismaGlobal.nexoraPrisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL must be configured with the Neon pooled PostgreSQL connection string");
    }

    prismaGlobal.nexoraPrisma = new PrismaClient({
      adapter: new PrismaNeon({
        connectionString,
        connectionTimeoutMillis: 10_000,
      }),
    });
  }

  return prismaGlobal.nexoraPrisma;
}
