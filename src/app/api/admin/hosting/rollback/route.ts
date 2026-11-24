import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getHostingProvider } from "@/lib/providers/registry";
import { manualRollbackEligibility } from "@/lib/providers/manual-rollback";

export const dynamic = "force-dynamic";

/**
 * Requests an administrator-approved rollback to an older successful production
 * release. This records the request only; provider completion is reconciled
 * separately and is never inferred from an accepted API request.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { siteId?: string; deploymentId?: string; confirm?: boolean };
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const deploymentId = typeof body.deploymentId === "string" ? body.deploymentId.trim() : "";
  if (!siteId || siteId.length > 128 || !deploymentId || deploymentId.length > 128) {
    return NextResponse.json({ error: "A valid siteId and deployment record ID are required" }, { status: 400 });
  }
  if (body.confirm !== true) {
    return NextResponse.json({ error: "Explicit rollback confirmation is required" }, { status: 400 });
  }

  const db = getDb();
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, name: true, status: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  let provider;
  try { provider = getHostingProvider("vercel"); } catch {
    return NextResponse.json({ error: "Vercel customer hosting is disabled; rollback is blocked." }, { status: 403 });
  }

  const [target, latestProduction] = await Promise.all([
    db.deployment.findFirst({
      where: { id: deploymentId, siteId },
      select: { id: true, status: true, hostingProvider: true, providerTarget: true, providerDeploymentId: true },
    }),
    db.deployment.findFirst({
      where: { siteId, hostingProvider: "vercel", status: "SUCCESS", providerTarget: "production", providerDeploymentId: { not: null } },
      select: { id: true },
      orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    }),
  ]);
  if (!target) return NextResponse.json({ error: "Rollback target was not found for this site" }, { status: 404 });

  const eligibilityError = manualRollbackEligibility({
    site,
    target,
    latestProductionDeploymentId: latestProduction?.id ?? null,
  });
  if (eligibilityError) return NextResponse.json({ error: eligibilityError }, { status: 409 });

  let auditLog;
  try {
    const remote = await provider.getDeployment(target.providerDeploymentId!);
    if (remote.projectId !== site.providerProjectId || remote.target !== "production" || remote.readyState !== "READY") {
      return NextResponse.json({ error: "Provider deployment ownership or production readiness could not be verified." }, { status: 409 });
    }
    // Persist intent before touching production. If audit storage is unavailable,
    // fail closed and do not send the provider rollback request.
    auditLog = await db.deploymentLog.create({
      data: {
        deploymentId: target.id,
        level: "warn",
        message: `Administrator ${user.id} initiated a production rollback request for site ${site.id}; provider outcome pending.`,
      },
      select: { id: true },
    });
    await provider.rollbackDeployment(
      site.providerProjectId!,
      target.providerDeploymentId!,
      "Nexora administrator-approved rollback"
    );
    await db.deploymentLog.update({
      where: { id: auditLog.id },
      data: { message: `Administrator ${user.id} requested a production rollback for site ${site.id}. Provider accepted the request; completion and health are not yet confirmed.` },
    });
    return NextResponse.json({
      status: "ROLLBACK_REQUESTED",
      siteId: site.id,
      deploymentRecordId: target.id,
      providerDeploymentId: target.providerDeploymentId,
      rollbackCompleted: false,
      trafficChangeConfirmed: false,
      message: "Vercel accepted the rollback request. Verify deployment status and production health before treating recovery as complete.",
    }, { status: 202 });
  } catch {
    if (auditLog) {
      await db.deploymentLog.update({
        where: { id: auditLog.id },
        data: { level: "error", message: `Administrator ${user.id} rollback request outcome is uncertain for site ${site.id}; provider acceptance could not be confirmed. Check Vercel before retrying.` },
      }).catch(() => undefined);
    }
    return NextResponse.json({ error: "The rollback request could not be confirmed. Check the provider before retrying; do not assume production traffic was restored." }, { status: 502 });
  }
}
