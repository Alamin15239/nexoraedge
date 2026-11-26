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
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return null;
    if (!(parsed.hostname === "vercel.app" || parsed.hostname.endsWith(".vercel.app"))) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Lightweight smoke test of the immutable deployment URL before marking it successful. */
export async function probeProviderDeployment(value: string): Promise<{ healthy: boolean; status: number | null }> {
  const url = normalizeProviderDeploymentUrl(value);
  if (!url) return { healthy: false, status: null };
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { range: "bytes=0-0", accept: "text/html,*/*;q=0.8" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const healthy = response.status >= 200 && response.status < 300;
    await response.body?.cancel().catch(() => undefined);
    return { healthy, status: response.status };
  } catch {
    return { healthy: false, status: null };
  }
}
async function preserveSiteAfterProviderFailure(db: PrismaClient, siteId: string, deploymentId: string, hostingProvider: string, message: string): Promise<void> {
  const [site, previousSuccess] = await Promise.all([
    db.site.findUnique({ where: { id: siteId }, select: { status: true } }),
    db.deployment.findFirst({
      where: {
        siteId,
        id: { not: deploymentId },
        hostingProvider,
        status: "SUCCESS",
        providerTarget: "production",
        providerDeploymentId: { not: null },
      },
      select: { id: true },
      orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    }),
  ]);
  if (site && site.status !== "SUSPENDED") {
    await db.site.update({ where: { id: siteId }, data: { status: previousSuccess ? "ACTIVE" : "FAILED", lastError: message } }).catch(() => undefined);
  }
}

/** Throttled, race-safe provider status reconciliation for an existing provider deployment. */
export async function syncProviderDeployment(db: PrismaClient, deploymentId: string): Promise<void> {
  const row = await db.deployment.findUnique({
    where: { id: deploymentId },
    select: {
      id: true, siteId: true, repoUrl: true, branch: true, fileCount: true, totalSize: true,
      hostingProvider: true, providerDeploymentId: true, providerStatus: true, status: true,
      site: { select: { providerProjectId: true } },
    },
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
  if (mapped.status === "SUCCESS" && !url) {
    await db.deployment.updateMany({
      where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
      data: { providerStatus: remote.readyState.slice(0, 80), status: "FAILED", error: "The hosting provider returned an invalid deployment URL.", finishedAt: new Date() },
    });
    await db.deploymentLog.create({
      data: { deploymentId, level: "error", message: "Provider marked the deployment ready but returned an invalid deployment URL; Nexora rejected it." },
    }).catch(() => undefined);
    await preserveSiteAfterProviderFailure(db, row.siteId, deploymentId, row.hostingProvider, "The hosting provider returned an invalid deployment URL.");
    return;
  }
  if (mapped.status === "SUCCESS" && url) {
    const health = await probeProviderDeployment(url);
    const isProduction = remote.target?.toLowerCase() === "production";
    if (!health.healthy && isProduction) {
      const [previous, siteState] = await Promise.all([
        db.deployment.findFirst({
          where: {
            siteId: row.siteId,
            id: { not: deploymentId },
            hostingProvider: row.hostingProvider,
            status: "SUCCESS",
            providerTarget: "production",
            providerDeploymentId: { not: null },
          },
          select: { providerDeploymentId: true, providerTarget: true },
          orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
        }),
        db.site.findUnique({ where: { id: row.siteId }, select: { status: true } }),
      ]);
      let rollbackRequested = false;
      let rollbackError: string | null = null;
      if (previous?.providerDeploymentId && row.site.providerProjectId) {
        try {
          await getHostingProvider(row.hostingProvider).rollbackDeployment(
            row.site.providerProjectId,
            previous.providerDeploymentId,
            "Nexora automatic rollback: new release failed its production health check"
          );
          // A successful API response confirms only that Vercel accepted the
          // rollback request. It does not prove the previous release is live.
          rollbackRequested = true;
        } catch {
          rollbackError = "Automatic rollback request failed.";
        }
      }
      const message = health.status
        ? `Production deployment failed its health check (HTTP ${health.status}).`
        : "Production deployment failed its health check because it could not be reached.";
      await db.deployment.updateMany({
        where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
        data: { providerStatus: remote.readyState.slice(0, 80), providerDeploymentUrl: url, providerTarget: remote.target ?? null, status: "FAILED", error: message, finishedAt: new Date() },
      });
      if (siteState && siteState.status !== "SUSPENDED") {
        await db.site.update({
          where: { id: row.siteId },
          data: {
            // Keep the site non-active until a later health/alias check
            // proves the previous production release is actually serving.
            status: "FAILED",
            lastError: rollbackRequested
              ? `${message} The provider accepted a rollback request, but production recovery is not yet verified. Confirm the previous release is serving before reactivating this site.`
              : rollbackError
                ? `${message} ${rollbackError} Manual recovery may be required.`
                : `${message} No previous successful release was available for rollback.`,
          },
        }).catch(() => undefined);
      }
      await db.deploymentLog.create({
        data: { deploymentId, level: "error", message: rollbackRequested
          ? `${message} Provider accepted the rollback request; recovery still requires production health verification.`
          : `${message} ${rollbackError ?? "No eligible previous deployment was available for rollback."}` },
      }).catch(() => undefined);
      return;
    }
    if (!health.healthy) {
      if (health.status === 401 || health.status === 403) {
        await db.deployment.updateMany({
          where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
          data: { providerStatus: remote.readyState.slice(0, 80), providerDeploymentUrl: url, providerTarget: remote.target ?? null, status: "FAILED", error: "The staged deployment is protected from automated health checks. Configure a Vercel automation bypass before enabling customer hosting.", finishedAt: new Date() },
        });
        await db.deploymentLog.create({
          data: { deploymentId, level: "error", message: "Staged deployment returned HTTP 401/403. Nexora did not promote it; configure Vercel automation bypass before enabling customer hosting." },
        }).catch(() => undefined);
        await preserveSiteAfterProviderFailure(db, row.siteId, deploymentId, row.hostingProvider, "The staged deployment is protected from automated health checks; configure a Vercel automation bypass.");
        return;
      }
      await db.deployment.updateMany({
        where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
        data: { providerStatus: remote.readyState.slice(0, 80), providerDeploymentUrl: url, providerTarget: remote.target ?? null },
      });
      await db.deploymentLog.create({
        data: { deploymentId, level: "warn", message: health.status
          ? `Staged deployment smoke test returned HTTP ${health.status}; Nexora will retry before promotion.`
          : "Staged deployment smoke test could not reach the site; Nexora will retry before promotion." },
      }).catch(() => undefined);
      return;
    }
    if (!isProduction) {
      if (!row.site.providerProjectId) {
        await db.deployment.updateMany({
          where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
          data: { status: "FAILED", error: "The provider project is missing; the deployment was not promoted.", finishedAt: new Date() },
        });
        await preserveSiteAfterProviderFailure(db, row.siteId, deploymentId, row.hostingProvider, "The provider project is missing; the deployment was not promoted.");
        return;
      }
      // A successful promotion request is persisted before the next poll.
      // Do not submit it again while the provider still reports the deployment
      // as a preview; keep polling until Vercel confirms the production target.
      if (row.providerStatus !== "PROMOTING") {
        try {
          await getHostingProvider(row.hostingProvider).promoteDeployment(row.site.providerProjectId, row.providerDeploymentId!);
          await db.deployment.updateMany({
            where: { id: deploymentId, status: { in: [...ACTIVE_STATUSES] } },
            data: { providerStatus: "PROMOTING", providerDeploymentUrl: url, providerTarget: remote.target ?? "preview" },
          });
          await db.deploymentLog.create({
            data: { deploymentId, level: "info", message: "Staged deployment passed its smoke test. Production promotion requested; Nexora will verify production readiness before marking it successful." },
          }).catch(() => undefined);
        } catch {
          await db.deploymentLog.create({
            data: { deploymentId, level: "warn", message: "Staged deployment passed its smoke test, but promotion could not be confirmed. Nexora will retry without changing the active release." },
          }).catch(() => undefined);
        }
      }
      return;
    }
  }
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
      await db.site.updateMany({
        where: { id: row.siteId, status: { not: "SUSPENDED" } },
        data: { status: "ACTIVE", lastError: null, fileCount: row.fileCount, totalSize: row.totalSize, repoUrl: row.repoUrl, branch: row.branch },
      }).catch(() => undefined);
    } else if (mapped.status === "FAILED") {
      const [site, previousSuccess] = await Promise.all([
        db.site.findUnique({ where: { id: row.siteId }, select: { status: true } }),
        db.deployment.findFirst({
          where: {
            siteId: row.siteId,
            id: { not: deploymentId },
            hostingProvider: row.hostingProvider,
            status: "SUCCESS",
            providerTarget: "production",
          },
          select: { id: true },
          orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
        }),
      ]);
      if (site && site.status !== "SUSPENDED") {
        await db.site.update({
          where: { id: row.siteId },
          data: { status: previousSuccess ? "ACTIVE" : "FAILED", lastError: mapped.error },
        }).catch(() => undefined);
      }
    }
    await db.deploymentLog.create({
      data: { deploymentId, level: mapped.status === "FAILED" ? "error" : "info", message: `Hosting provider status: ${remote.readyState}` },
    });
  }
}
