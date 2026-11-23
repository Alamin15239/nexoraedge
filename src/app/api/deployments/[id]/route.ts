import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { toDeploymentItem } from "@/lib/deploy-service";
import { getUserToken } from "@/lib/github";
import { advanceRemoteBuild } from "@/lib/remote-build";
import { syncProviderDeployment } from "@/lib/providers/sync-deployment";

export const dynamic = "force-dynamic";

/**
 * Deployment status + streaming logs.
 * Query: ?since=<lastLogId> → returns only log lines with id > since (cursor poll).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const since = Number.parseInt(req.nextUrl.searchParams.get("since") ?? "0", 10) || 0;

  const db = getDb();
  await ensureSitesSchema(db);

  let deployment = await db.deployment.findFirst({
    where: { id, userId: sessionUser.id },
    include: { site: { select: { subdomain: true, name: true } } },
  });
  if (!deployment) return NextResponse.json({ error: "Deployment not found" }, { status: 404 });

  if (deployment.hostingProvider !== "nexora-static" && deployment.providerDeploymentId) {
    await syncProviderDeployment(db, deployment.id).catch(() => undefined);
    deployment = await db.deployment.findFirst({
      where: { id, userId: sessionUser.id },
      include: { site: { select: { subdomain: true, name: true } } },
    }) ?? deployment;
  }

  // Remote builds (GitHub Actions) are driven by client polling: every status
  // poll runs one throttled advance step detached.
  if (deployment.hostingProvider === "nexora-static" && deployment.status === "BUILDING") {
    const ghToken = await getUserToken(db, sessionUser.id).catch(() => null);
    void advanceRemoteBuild(db, id, ghToken).catch(() => undefined);
  }

  const logs = await db.deploymentLog.findMany({
    where: { deploymentId: id, id: { gt: since }, level: { not: "debug" } },
    orderBy: { id: "asc" },
    take: 200,
  });

  return NextResponse.json({
    deployment: toDeploymentItem(deployment),
    logs: logs.map((l) => ({
      id: l.id,
      level: l.level,
      message: l.message,
      createdAt: l.createdAt.toISOString(),
    })),
  });
}
