/* Create or refresh the local E2E account in PostgreSQL. */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { scryptSync, randomBytes } from "node:crypto";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");

const salt = randomBytes(16).toString("hex");
const hash = scryptSync("TestPass123!", salt, 64).toString("hex");
const stored = `${salt}:${hash}`;
const pool = new Pool({ connectionString, max: 1 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

try {
  await prisma.user.upsert({
    where: { email: "e2e@nexoraedge.digital" },
    update: { password: stored, emailVerifiedAt: new Date(), sessionVersion: 0 },
    create: {
      id: "usr-e2e-local",
      email: "e2e@nexoraedge.digital",
      name: "E2E Tester",
      password: stored,
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
    },
  });
  console.log("E2E user ready");
} finally {
  await prisma.$disconnect();
  await pool.end();
}
