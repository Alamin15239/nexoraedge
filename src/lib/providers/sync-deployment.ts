import type { PrismaClient } from "@prisma/client";
import { getHostingProvider, isHostingProviderEnabled } from "./registry";

const SYNC_INTERVAL_MS = 15_000;
const ACTIVE_STATUSES = ["QUEUED", "BUILDING", "DEPLOYING"] as const;

export function mapProviderDeploymentState(state: string): { status: "QUEUED" | "BUILDING" | "DEPLOYING" | "SUCCESS" | "FAILED" | "CANCELED" | null; terminal: boolean; error: string | null } {
  const normalized = state.trim().toUpperCase();
  if (normalized === "READY" || normalized === "SUCCEEDED") return { status: "SUCCESS", terminal: true, error: null };
  if (normalized === "ERROR" || normalized === "FAILED") return { status: "FAILED", terminal: true, error: "The hosting provider reported that this deployment failed." };
  if (normalized === "CANCELED" || normalized === "CANCELLED") return { status: "CANCELED", terminal: true, error: null };
  if (["QUEUED", "PENDING"].includes(normalized)) return { status: "QUEUED", terminal: false, error: null };
  if (["INITIALIZING", "BUILDING", "ANALYZING", "UPLOADING"].includes(normalized)) return { status: "BUILDING", terminal: false, error: null };
  if (["DEPLOYING", "PROMOTING"].includes(normalized)) return { status: "DEPLOYING", terminal: false, error: null };
  return { status: null, terminal: false, error: null };
}

/** Throttled, provider-neutral status reconciliation for an already-created provider deployment. */
export async function syncProviderDeployment(db: PrismaClient, deploymentId: string): Promise<void> {
  const row = await db.deployment.findUnique({
    where: { id: deploymentId },
    select: { id: true, hostingProvider: true, providerDeploymentId: true, status: true, lastProviderSyncAt: true },
  });
  if (!row || !row.providerDeploymentId || row.hostingProvider === "nexora-static") return;
  if (!ACTIVE_STATUSES.includes(row.status as typeof ACTIVE_STATUSES[number])) return;
  if (!isHostingProviderEnabled(row.hostingProvider)) return;
  if (row.lastProviderSyncAt && Date.now() - row.lastProviderSyncAt.getTime() < SYNC_INTERVAL_MS) return;

  const provider = getHostingProvider(row.hostingProvider);
  const remote = await provider.getDeployment(row.providerDeploymentId);
  const mapped = mapProviderDeploymentState(remote.readyState);
  const url = remote.url.startsWith("https://") || remote.url.startsWith("http://") ? remote.url : `https://${remote.url}`;
  const update = await db.deployment.updateMany({
    where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
    data: {
      providerStatus: remote.readyState.slice(0, 80),
      providerDeploymentUrl: url,
      providerTarget: remote.target ?? null,
      lastProviderSyncAt: new Date(),
      ...(mapped.status ? { status: mapped.status } : {}),
      ...(mapped.terminal ? { finishedAt: new Date(), error: mapped.error } : {}),
    },
  });
  if (update.count && mapped.status && mapped.status !== row.status) {
    await db.deploymentLog.create({
      data: { deploymentId, level: mapped.status === "FAILED" ? "error" : "info", message: `Hosting provider status: ${remote.readyState}` },
    });
  }
}
