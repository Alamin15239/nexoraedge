/* Seed NexoraEdge: admin account + demo customers, orders and invoices
   Local Node only (better-sqlite3 driver adapter; production D1 is seeded
   via d1-seed.sql instead — the engine-less client requires an adapter). */
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSQLite3 } from "@prisma/adapter-better-sqlite3";
import { randomBytes, scryptSync } from "crypto";

const prisma = new PrismaClient({
  adapter: new PrismaBetterSQLite3({
    url: process.env.DATABASE_URL || "file:./db/custom.db",
  }),
});

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function orderNumber(): string {
  return `NE-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 89999)}`;
}

function invoiceNumber(seq: number, year: number): string {
  return `INV-${year}-${String(seq).padStart(4, "0")}`;
}

const PLAN_PRICES: Record<string, number> = { starter: 2.99, business: 5.99, pro: 9.99 };
const PLAN_NAMES: Record<string, string> = {
  starter: "Starter Web Hosting",
  business: "Business Web Hosting",
  pro: "Pro Web Hosting",
};
const TLD_PRICES: Record<string, number> = {
  ".com": 10.99, ".digital": 24.99, ".net": 12.99, ".org": 11.99,
  ".io": 39.99, ".ai": 59.99, ".store": 3.99, ".online": 1.99,
  ".tech": 4.99, ".cloud": 8.99, ".site": 2.99, ".xyz": 1.99,
};

async function main() {
  // Set ADMIN_PASSWORD env var when seeding a production database.
  const adminPassword = process.env.ADMIN_PASSWORD || "NexoraAdmin2026!";
  const existingAdmin = await prisma.user.findUnique({
    where: { email: "admin@nexoraedge.digital" },
  });

  if (!existingAdmin) {
    await prisma.user.create({
      data: {
        email: "admin@nexoraedge.digital",
        name: "NexoraEdge Admin",
        password: hashPassword(adminPassword),
        role: "ADMIN",
      },
    });
    console.log("Created admin: admin@nexoraedge.digital");
  } else {
    console.log("Admin already exists, skipping admin creation");
  }

  // Set SEED_DEMO=false to skip the 4 demo customers and 10 demo orders
  // (recommended for a production database).
  if (process.env.SEED_DEMO === "false") {
    console.log("SEED_DEMO=false, skipping demo data");
    return;
  }

  const invoiceCount = await prisma.invoice.count();
  if (invoiceCount > 0) {
    console.log("Demo data already present, skipping demo seed");
    return;
  }

  const demoCustomers = [
    { name: "Amira Al-Rashid", email: "amira@example.com" },
    { name: "Diego Fernandez", email: "diego@example.com" },
    { name: "Lena Kowalski", email: "lena@example.com" },
    { name: "Omar Haddad", email: "omar@example.com" },
  ];

  const password = hashPassword("Customer123!");
  const users: { id: string }[] = [];
  for (const c of demoCustomers) {
    const u = await prisma.user.upsert({
      where: { email: c.email },
      update: {},
      create: { email: c.email, name: c.name, password, role: "CUSTOMER" },
    });
    users.push(u);
  }

  // 6 months of demo orders
  const now = new Date();
  let seq = 1;
  const demos: { userIndex: number; monthsAgo: number; kind: "HOSTING" | "DOMAIN"; plan?: string; tld?: string; domain: string }[] = [
    { userIndex: 0, monthsAgo: 5, kind: "HOSTING", plan: "business", domain: "amiradesigns.com" },
    { userIndex: 0, monthsAgo: 5, kind: "DOMAIN", tld: ".com", domain: "amiradesigns.com" },
    { userIndex: 1, monthsAgo: 4, kind: "HOSTING", plan: "starter", domain: "diegotracks.online" },
    { userIndex: 1, monthsAgo: 3, kind: "DOMAIN", tld: ".online", domain: "diegotracks.online" },
    { userIndex: 2, monthsAgo: 3, kind: "HOSTING", plan: "pro", domain: "kowalski.dev" },
    { userIndex: 2, monthsAgo: 2, kind: "HOSTING", plan: "business", domain: "Business Web Hosting" },
    { userIndex: 3, monthsAgo: 2, kind: "DOMAIN", tld: ".ai", domain: "omarforge.ai" },
    { userIndex: 3, monthsAgo: 1, kind: "HOSTING", plan: "pro", domain: "omarforge.ai" },
    { userIndex: 0, monthsAgo: 0, kind: "DOMAIN", tld: ".digital", domain: "atelier.digital" },
    { userIndex: 2, monthsAgo: 0, kind: "HOSTING", plan: "starter", domain: "lenatests.site" },
  ];

  for (const d of demos) {
    const created = new Date(now);
    created.setMonth(created.getMonth() - d.monthsAgo);
    created.setDate(Math.max(1, created.getDate() - 3));

    const renews = new Date(created);
    renews.setMonth(renews.getMonth() + 12);

    const price =
      d.kind === "HOSTING" ? PLAN_PRICES[d.plan!] * 12 : TLD_PRICES[d.tld!];

    const order = await prisma.order.create({
      data: {
        orderNumber: orderNumber(),
        userId: users[d.userIndex].id,
        total: Math.round(price * 100) / 100,
        status: "PAID",
        createdAt: created,
        items: {
          create: {
            productType: d.kind,
            productName: d.kind === "HOSTING" ? PLAN_NAMES[d.plan!] : d.domain,
            plan: d.kind === "HOSTING" ? d.plan : null,
            termMonths: 12,
            price: Math.round(price * 100) / 100,
            status: "ACTIVE",
            renewsAt: renews,
            createdAt: created,
          },
        },
      },
    });

    await prisma.invoice.create({
      data: {
        number: invoiceNumber(seq++, created.getFullYear()),
        userId: users[d.userIndex].id,
        orderId: order.id,
        amount: order.total,
        status: "PAID",
        createdAt: created,
      },
    });
  }

  console.log(`Seeded ${demos.length} demo orders`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
