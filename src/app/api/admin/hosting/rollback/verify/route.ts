import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getHostingProvider } from "@/lib/providers/registry";
import { matchingVerifiedProductionAliases, probeVerifiedProductionAlias } from "@/lib/providers/manual-rollback";

export const dynamic = "force-dynamic";

/**
 * Reconciles an accepted rollback request. It never changes provider traffic:
 * it verifies Vercel's live alias assignment and probes the site's verified
 * production hostname before marking the Nexora site healthy.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { siteId?: string; deploymentId?: string };
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const deploymentId = typeof body.deploymentId === "string" ? body.deploymentId.trim() : "";
  if (!siteId || siteId.length > 128 || !deploymentId || deploymentId.length > 128) {
    return NextResponse.json({ error: "A valid siteId and deployment record ID are required" }, { status: 400 });
  }

  const db = getDb();
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, status: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.status === "SUSPENDED") return NextResponse.json({ error: "Suspended sites cannot be marked healthy." }, { status: 409 });
  if (site.hostingProvider !== "vercel" || !site.providerProjectId) {
    return NextResponse.json({ error: "Site is not assigned to an eligible Vercel project." }, { status: 409 });
  }

  const [target, verifiedDomains, audit] = await Promise.all([
    db.deployment.findFirst({
      where: { id: deploymentId, siteId, hostingProvider: "vercel", status: "SUCCESS", providerTarget: "production", providerDeploymentId: { not: null } },
      select: { id: true, providerDeploymentId: true },
    }),
    db.siteDomain.findMany({
      where: { siteId, status: { in: ["VERIFIED", "ACTIVE"] } },
      select: { domain: true },
    }),
    db.deploymentLog.findFirst({
      where: {
        deploymentId,
        AND: [{ message: { contains: "Administrator" } }, { message: { contains: "rollback" } }, { message: { contains: "Provider accepted the request" } }],
      },
      select: { id: true },
    }),
  ]);
  if (!target?.providerDeploymentId) {
    return NextResponse.json({ error: "A successful production rollback target for this site was not found." }, { status: 404 });
  }
  if (!audit) {
    return NextResponse.json({ error: "No administrator rollback request was found for this deployment. Verification is not authorized." }, { status: 409 });
  }
  const expectedDomains = verifiedDomains.map((item) => item.domain);
  if (!expectedDomains.length) {
    return NextResponse.json({
      status: "ROLLBACK_PENDING",
      rollbackCompleted: false,
      trafficChangeConfirmed: false,
      healthCheck: { healthy: false, status: null },
      message: "No verified site domain is available for production traffic verification.",
    });
  }

  let provider;
  try { provider = getHostingProvider("vercel"); } catch {
    return NextResponse.json({ error: "Vercel customer hosting is disabled; rollback verification is blocked." }, { status: 403 });
  }

  try {
    const [remote, assignedAliases] = await Promise.all([
      provider.getDeployment(target.providerDeploymentId),
      provider.listDeploymentAliases(target.providerDeploymentId),
    ]);
    if (remote.projectId !== site.providerProjectId || remote.target !== "production" || remote.readyState !== "READY") {
      return NextResponse.json({
        status: "ROLLBACK_PENDING",
        rollbackCompleted: false,
        trafficChangeConfirmed: false,
        healthCheck: { healthy: false, status: null },
        message: "Vercel has not yet confirmed that the target is a READY production deployment owned by this project.",
      });
    }
    const matchingAliases = matchingVerifiedProductionAliases(expectedDomains, assignedAliases.map((item) => item.alias));
    const normalizedExpectedDomains = [...new Set(expectedDomains.map((domain) => domain.trim().toLowerCase().replace(/\.$/, "")))];
    if (!matchingAliases.length || matchingAliases.length !== normalizedExpectedDomains.length) {
      return NextResponse.json({
        status: "ROLLBACK_PENDING",
        rollbackCompleted: false,
        trafficChangeConfirmed: false,
        healthCheck: { healthy: false, status: null },
        matchingAliases,
        message: "The target deployment does not yet own every verified production domain for this site.",
      });
    }

    let healthStatus: number | null = null;
    for (const alias of matchingAliases) {
      const health = await probeVerifiedProductionAlias(alias, expectedDomains);
      healthStatus = health.status;
      if (!health.healthy) {
        return NextResponse.json({
          status: "ROLLBACK_PENDING",
          rollbackCompleted: false,
          trafficChangeConfirmed: false,
          healthCheck: { healthy: false, status: healthStatus },
          matchingAliases,
          failedAlias: alias,
          message: "At least one verified production domain failed its HTTPS health check. Nexora site status was not changed.",
        });
      }
    }
    const healthyAlias = matchingAliases[0];

    await db.$transaction(async (tx) => {
      const updated = await tx.site.updateMany({
        where: { id: site.id, status: { not: "SUSPENDED" }, hostingProvider: "vercel", providerProjectId: site.providerProjectId },
        data: { status: "ACTIVE", lastError: null },
      });
      if (!updated.count) throw new Error("Site state changed during verification.");
      await tx.deploymentLog.create({
        data: {
          deploymentId: target.id,
          level: "info",
          message: `Administrator ${user.id} verified rollback completion: Vercel assigned production alias ${healthyAlias} to this deployment and HTTPS returned HTTP ${healthStatus}. Nexora site marked ACTIVE.`,
        },
      });
    });
    return NextResponse.json({
      status: "ROLLBACK_VERIFIED",
      rollbackCompleted: true,
      trafficChangeConfirmed: true,
      productionAlias: healthyAlias,
      healthCheck: { healthy: true, status: healthStatus },
      message: "Vercel alias ownership and production HTTPS health are confirmed. Nexora site status is ACTIVE.",
    });
  } catch {
    return NextResponse.json({
      status: "ROLLBACK_PENDING",
      rollbackCompleted: false,
      trafficChangeConfirmed: false,
      healthCheck: { healthy: false, status: null },
      message: "Vercel rollback state could not be verified. Nexora site status was not changed; retry verification after checking provider availability.",
    }, { status: 202 });
  }
}
