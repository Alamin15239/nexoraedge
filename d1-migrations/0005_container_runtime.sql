-- 0005_container_runtime.sql — Phase 2: AWS Fargate container serving.
-- Sites can now be CONTAINER-backed (ECS Fargate tasks, scale-to-zero)
-- instead of D1-served static files.
--
-- Apply ONCE via the Cloudflare dashboard → D1 → nexoraedge-db → Console
-- (or: npx wrangler d1 execute DB --remote --file ./d1-migrations/0005_container_runtime.sql).
-- SQLite ALTER TABLE ADD COLUMN fails if the column already exists — that
-- "duplicate column" error means it is already applied. The runtime bootstrap
-- in src/lib/sites-schema.ts also self-heals these columns.

ALTER TABLE "Site" ADD COLUMN "runtime" TEXT NOT NULL DEFAULT 'STATIC';
ALTER TABLE "Site" ADD COLUMN "runtimeState" TEXT;
ALTER TABLE "Site" ADD COLUMN "lastRequestAt" DATETIME;
ALTER TABLE "Site" ADD COLUMN "awsTargetGroupArn" TEXT;
ALTER TABLE "Site" ADD COLUMN "awsRuleArn" TEXT;
ALTER TABLE "Site" ADD COLUMN "awsTaskArn" TEXT;
