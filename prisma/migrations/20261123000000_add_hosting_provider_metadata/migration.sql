-- Provider metadata is additive. Existing sites and deployments remain on Nexora's current static host.
ALTER TABLE "Site"
  ADD COLUMN "hostingProvider" TEXT NOT NULL DEFAULT 'nexora-static',
  ADD COLUMN "providerProjectId" TEXT,
  ADD COLUMN "providerProjectName" TEXT;

ALTER TABLE "Deployment"
  ADD COLUMN "hostingProvider" TEXT NOT NULL DEFAULT 'nexora-static',
  ADD COLUMN "providerDeploymentId" TEXT,
  ADD COLUMN "providerDeploymentUrl" TEXT,
  ADD COLUMN "providerStatus" TEXT,
  ADD COLUMN "providerTarget" TEXT;

CREATE INDEX "Site_hostingProvider_providerProjectId_idx"
  ON "Site"("hostingProvider", "providerProjectId");
CREATE INDEX "Deployment_hostingProvider_providerDeploymentId_idx"
  ON "Deployment"("hostingProvider", "providerDeploymentId");
