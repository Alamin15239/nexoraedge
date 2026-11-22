import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";

const isVercelProduction =
  process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production";

if (!isVercelProduction) {
  console.log("[db] Production migration skipped outside a Vercel production build.");
  process.exit(0);
}

const directUrl = process.env.DATABASE_URL_UNPOOLED;
if (!directUrl) {
  throw new Error("[db] DATABASE_URL_UNPOOLED is required for production migrations.");
}

const expectedMigration = "20261122000000_init";
const requiredBaselineTables = [
  "User",
  "AuthToken",
  "Order",
  "OrderItem",
  "Invoice",
  "Site",
  "SiteDomain",
  "SiteEnvVar",
  "SiteFile",
  "Deployment",
  "DeploymentLog",
  "GithubToken",
  "GithubInstallation",
  "GithubAppConfig",
];

const sql = neon(directUrl);
const migrationTable = await sql`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists`;
const publicObjects = await sql`
  SELECT c.relname AS name, c.relkind AS kind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
  ORDER BY c.relkind, c.relname
`;

if (!migrationTable[0]?.exists) {
  if (publicObjects.length > 0) {
    const names = publicObjects.map((object) => object.name).join(", ");
    throw new Error(
      `[db] Public schema is not empty (${names}) and has no Prisma migration history. Refusing to migrate.`
    );
  }
  console.log("[db] Read-only preflight passed: public schema is empty.");
} else {
  const history = await sql`
    SELECT migration_name, finished_at, rolled_back_at
    FROM public._prisma_migrations
    ORDER BY started_at
  `;
  const initialMigration = history.find(
    (migration) => migration.migration_name === expectedMigration
  );
  const unfinishedMigrations = history.filter(
    (migration) => migration.finished_at === null || migration.rolled_back_at !== null
  );
  const actualTables = new Set(
    publicObjects
      .filter((object) => object.kind === "r" || object.kind === "p")
      .map((object) => object.name)
  );
  const missingBaselineTables = requiredBaselineTables.filter(
    (table) => !actualTables.has(table)
  );

  if (
    !initialMigration ||
    initialMigration.finished_at === null ||
    initialMigration.rolled_back_at !== null ||
    unfinishedMigrations.length > 0 ||
    missingBaselineTables.length > 0
  ) {
    throw new Error(
      "[db] Existing Prisma migration history or baseline schema is incomplete or unexpected. Refusing to modify it."
    );
  }

  console.log("[db] Existing Prisma migration history and baseline schema verified.");
}

console.log("[db] Applying pending Prisma migrations with DATABASE_URL_UNPOOLED.");

const prismaCli = fileURLToPath(
  new URL("../node_modules/prisma/build/index.js", import.meta.url)
);
const result = spawnSync(
  process.execPath,
  [prismaCli, "migrate", "deploy"],
  { stdio: "inherit", env: process.env }
);

if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

console.log("[db] Production Prisma migrations completed.");
