ALTER TABLE "RemoteBuildSecret"
  ADD COLUMN "runId" BIGINT;

CREATE UNIQUE INDEX "RemoteBuildSecret_runId_key"
  ON "RemoteBuildSecret"("runId");
