import type { PrismaClient } from "@prisma/client";
import { getHostingProvider, isHostingProviderEnabled } from "./registry";

const SYNC_INTERVAL_MS = 15_000;
const ACTIVE_STATUSES = ["QUEUED", "BUILDING", "DEPLOYING"] as const;

type MappedStatus = "QUEUED" | "BUILDING" | "DEPLOYING" | "SUCCESS" | "FAILED" | "CANCELED" | null;

export function mapProviderDeploymentState(state: string): { status: MappedStatus; terminal: boolean; error: string | null } {
  const normalized = state.trim().toUpperCase();
  if (normalized === "READY" || normalized === "SUCCEEDED") return { status: "SUCCESS", terminal: true, error: null };
  if (normalized === "ERROR" || normalized === "FAILED") return { status: "FAILED", terminal: true, error: "The hosting provider reported that this deployment failed." };
  if (normalized === "CANCELED" || normalized === "CANCELLED") return { status: "CANCELED", terminal: true, error: null };
  if (["QUEUED", "PENDING"].includes(normalized)) return { status: "QUEUED", terminal: false, error: null };
  if (["INITIALIZING", "BUILDING", "ANALYZING", "UPLOADING"].includes(normalized)) return { status: "BUILDING", terminal: false, error: null };
  if (["DEPLOYING", "PROMOTING"].includes(normalized)) return { status: "DEPLOYING", terminal: false, error: null };
  return { status: null, terminal: false, error: null };
}

export function normalizeProviderDeploymentUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw || raw.length > 2048) return null;
  const candidate = raw.startsWith("https://") || raw.startsWith("http://") ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Throttled, race-safe provider status reconciliation for an existing provider deployment. */
export async function syncProviderDeployment(db: PrismaClient, deploymentId: string): Promise<void> {
  const row = await db.deployment.findUnique({
    where: { id: deploymentId },
    select: { id: true, siteId: true, repoUrl: true, branch: true, fileCount: true, totalSize: true, hostingProvider: true, providerDeploymentId: true, status: true },
  });
  if (!row || !row.providerDeploymentId || row.hostingProvider === "nexora-static") return;
  if (!ACTIVE_STATUSES.includes(row.status as typeof ACTIVE_STATUSES[number])) return;
  if (!isHostingProviderEnabled(row.hostingProvider)) return;

  // Claim the polling slot atomically so parallel dashboard requests cannot fan out.
  const now = new Date();
  const cutoff = new Date(now.getTime() - SYNC_INTERVAL_MS);
  const claim = await db.deployment.updateMany({
    where: {
      id: deploymentId,
      status: { in: [...ACTIVE_STATUSES] },
      OR: [{ lastProviderSyncAt: null }, { lastProviderSyncAt: { lt: cutoff } }],
    },
    data: { lastProviderSyncAt: now },
  });
  if (!claim.count) return;

  let remote;
  try {
    remote = await getHostingProvider(row.hostingProvider).getDeployment(row.providerDeploymentId);
  } catch {
    await db.deploymentLog.create({
      data: { deploymentId, level: "warn", message: "Could not refresh hosting provider status; it will be retried shortly." },
    }).catch(() => undefined);
    return;
  }

  const mapped = mapProviderDeploymentState(remote.readyState);
  const url = normalizeProviderDeploymentUrl(remote.url);
  const update = await db.deployment.updateMany({
    where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
    data: {
      providerStatus: remote.readyState.slice(0, 80),
      ...(url ? { providerDeploymentUrl: url } : {}),
      providerTarget: remote.target ?? null,
      ...(mapped.status ? { status: mapped.status } : {}),
      ...(mapped.terminal ? { finishedAt: new Date(), error: mapped.error } : {}),
    },
  });
  if (update.count && mapped.status && mapped.status !== row.status) {
    if (mapped.status === "SUCCESS") {
      await db.site.update({
        where: { id: row.siteId },
        data: { status: "ACTIVE", lastError: null, fileCount: row.fileCount, totalSize: row.totalSize, repoUrl: row.repoUrl, branch: row.branch },
      }).catch(() => undefined);
    } else if (mapped.status === "FAILED") {
      const site = await db.site.findUnique({ where: { id: row.siteId }, select: { status: true, fileCount: true } });
      if (site && site.status !== "SUSPENDED") {
        await db.site.update({
          where: { id: row.siteId },
          data: { status: site.fileCount > 0 ? "ACTIVE" : "FAILED", lastError: mapped.error },
        }).catch(() => undefined);
      }
    }
    await db.deploymentLog.create({
      data: { deploymentId, level: mapped.status === "FAILED" ? "error" : "info", message: `Hosting provider status: ${remote.readyState}` },
    });
  }
}
