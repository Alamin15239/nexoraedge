-- 0004_oci_builds.sql — OCI container-image deployment support.
-- Adds the image columns the verified GitHub Actions callback writes to after
-- a successful container build.
--
-- Apply ONCE via the Cloudflare dashboard → D1 → nexoraedge-db → Console
-- (or: npx wrangler d1 execute DB --remote --file ./d1-migrations/0004_oci_builds.sql).
-- SQLite ALTER TABLE ADD COLUMN fails if the column already exists — if you
-- re-run this file and it errors with "duplicate column name", the migration
-- is already applied. The runtime bootstrap in src/lib/sites-schema.ts also
-- self-heals these columns, so this file is a belt-and-braces record.

ALTER TABLE "Deployment" ADD COLUMN "imageRef" TEXT;
ALTER TABLE "Deployment" ADD COLUMN "imageDigest" TEXT;
