CREATE TABLE "RemoteBuildSecret" (
  "id" TEXT NOT NULL,
  "deploymentId" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "repo" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "commitSha" TEXT NOT NULL,
  "encryptedPayload" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RemoteBuildSecret_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RemoteBuildSecret_deploymentId_key"
  ON "RemoteBuildSecret"("deploymentId");
CREATE INDEX "RemoteBuildSecret_expiresAt_idx"
  ON "RemoteBuildSecret"("expiresAt");

ALTER TABLE "RemoteBuildSecret"
  ADD CONSTRAINT "RemoteBuildSecret_deploymentId_fkey"
  FOREIGN KEY ("deploymentId") REFERENCES "Deployment"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
