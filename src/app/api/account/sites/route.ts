import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { createDeployment, toDeploymentItem } from "@/lib/deploy-service";
import { parseRepoInput, SiteError, toSiteItem } from "@/lib/sites";
import { GhError } from "@/lib/github";

export const dynamic = "force-dynamic";

/** List the user's sites (projects) — status reflects the latest deployment. */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  const sites = await db.site.findMany({
    where: { userId: sessionUser.id },
    orderBy: { updatedAt: "desc" },
  });
  return NextResponse.json({ sites: sites.map(toSiteItem) });
}

/**
 * Legacy entry point kept for compatibility: starts an async deployment from a
 * repo URL string. Prefer POST /api/deployments with owner/repo from the picker.
 */
export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { repoUrl?: string; branch?: string; subdomain?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const repoInput = (body.repoUrl ?? "").trim();
  if (!repoInput) {
    return NextResponse.json({ error: "Enter a GitHub repository, e.g. owner/my-site" }, { status: 400 });
  }

  const db = getDb();
  await ensureSitesSchema(db);

  try {
    const parsed = parseRepoInput(repoInput);
    const deployment = await createDeployment(db, {
      userId: sessionUser.id,
      owner: parsed.owner,
      repo: parsed.repo,
      branch: body.branch?.trim() || undefined,
      subdomain: body.subdomain?.trim() || undefined,
    });
    return NextResponse.json(
      { deploymentId: deployment.id, status: deployment.status, message: "Deployment queued" },
      { status: 202 }
    );
  } catch (error) {
    const message =
      error instanceof SiteError || error instanceof GhError ? error.message : "Could not start the deployment";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
