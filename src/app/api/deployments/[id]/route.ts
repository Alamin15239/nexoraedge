import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { toDeploymentItem } from "@/lib/deploy-service";
import { getUserToken } from "@/lib/github";
import { advanceRemoteBuild } from "@/lib/remote-build";
import { advanceOciBuild } from "@/lib/oci-build";
import { getCloudflareContext } from "@opennextjs/cloudflare";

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

  const deployment = await db.deployment.findFirst({
    where: { id, userId: sessionUser.id },
    include: { site: { select: { subdomain: true, name: true } } },
  });
  if (!deployment) return NextResponse.json({ error: "Deployment not found" }, { status: 404 });

  // Remote builds (GitHub Actions) are driven by client polling: every status
  // poll schedules one throttled advance step inside waitUntil. Static builds
  // and OCI container builds are separate state machines — each no-ops unless
  // its own dispatch marker is present.
  if (deployment.status === "BUILDING") {
    try {
      const { ctx: cfCtx } = getCloudflareContext();
      const ghToken = await getUserToken(db, sessionUser.id).catch(() => null);
      cfCtx.waitUntil(advanceRemoteBuild(db, id, ghToken));
      cfCtx.waitUntil(advanceOciBuild(db, id, ghToken));
    } catch {
      // no Cloudflare context (local dev) — the next poll retries
    }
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
