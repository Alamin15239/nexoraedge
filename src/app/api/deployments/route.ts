import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { createDeployment, toDeploymentItem } from "@/lib/deploy-service";
import { parseRepoInput, SiteError } from "@/lib/sites";
import { GhError, getUserToken } from "@/lib/github";
import { advanceRemoteBuild } from "@/lib/remote-build";
import { syncProviderDeployment } from "@/lib/providers/sync-deployment";

export const dynamic = "force-dynamic";

/** Recent deployments for the signed-in user (with live status for the list view). */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  let rows = await db.deployment.findMany({
    where: { userId: sessionUser.id },
    orderBy: { createdAt: "desc" },
    take: 30,
    include: { site: { select: { subdomain: true, name: true } } },
  });

  const providerRows = rows.filter((row) => row.hostingProvider !== "nexora-static" && row.providerDeploymentId).slice(0, 5);
  if (providerRows.length) {
    await Promise.all(providerRows.map((row) => syncProviderDeployment(db, row.id).catch(() => undefined)));
    rows = await db.deployment.findMany({
      where: { userId: sessionUser.id },
      orderBy: { createdAt: "desc" },
      take: 30,
      include: { site: { select: { subdomain: true, name: true } } },
    });
  }

  // Keep remote builds moving even when no monitor is open: the dashboard
  // polls this list every 3s while anything is active. Each advance logs its
  // own progress; the next poll continues where it stopped.
  const building = rows.filter((r) => r.hostingProvider === "nexora-static" && r.status === "BUILDING").slice(0, 2);
  if (building.length > 0) {
    const ghToken = await getUserToken(db, sessionUser.id).catch(() => null);
    for (const row of building) {
      void advanceRemoteBuild(db, row.id, ghToken).catch(() => undefined);
    }
  }

  return NextResponse.json({ deployments: rows.map(toDeploymentItem) });
}

/**
 * Create + start a deployment.
 * Body: { owner, repo, branch?, subdomain? } for a new site, or { siteId } to redeploy.
 * Returns immediately with the QUEUED deployment; logs stream via GET /api/deployments/[id].
 */
export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: {
    owner?: string;
    repo?: string;
    repoUrl?: string;
    branch?: string;
    subdomain?: string;
    siteId?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const db = getDb();
  await ensureSitesSchema(db);

  try {
    if (body.siteId) {
      const site = await db.site.findFirst({ where: { id: body.siteId, userId: sessionUser.id } });
      if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
      const parsed = parseRepoInput(site.repoUrl);
      const deployment = await createDeployment(db, {
        userId: sessionUser.id,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: body.branch?.trim() || site.branch,
        siteId: site.id,
      });
      return NextResponse.json({ deploymentId: deployment.id, status: deployment.status }, { status: 202 });
    }

    let owner = body.owner?.trim() ?? "";
    let repo = body.repo?.trim() ?? "";
    if ((!owner || !repo) && body.repoUrl) {
      const parsed = parseRepoInput(body.repoUrl);
      owner = parsed.owner;
      repo = parsed.repo;
    }
    if (!owner || !repo || owner.includes("/") || repo.includes("/")) {
      return NextResponse.json(
        { error: "Provide owner and repo separately, or a repoUrl like owner/my-site" },
        { status: 400 }
      );
    }

    const deployment = await createDeployment(db, {
      userId: sessionUser.id,
      owner,
      repo,
      branch: body.branch?.trim() || undefined,
      subdomain: body.subdomain?.trim() || undefined,
    });
    return NextResponse.json({ deploymentId: deployment.id, status: deployment.status }, { status: 202 });
  } catch (error) {
    const message =
      error instanceof SiteError || error instanceof GhError
        ? error.message
        : "Could not start the deployment — please try again";
    if (!(error instanceof SiteError) && !(error instanceof GhError)) {
      console.error("create deployment error", error);
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
