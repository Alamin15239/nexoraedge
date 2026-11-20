import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { createDeployment } from "@/lib/deploy-service";
import { parseRepoInput, SiteError } from "@/lib/sites";
import { GhError } from "@/lib/github";

export const dynamic = "force-dynamic";

/** Redeploy: queue a fresh deployment for an existing site (same repo + branch). */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  try {
    const parsed = parseRepoInput(site.repoUrl);
    const deployment = await createDeployment(db, {
      userId: sessionUser.id,
      owner: parsed.owner,
      repo: parsed.repo,
      branch: site.branch,
      siteId: site.id,
    });
    return NextResponse.json(
      { deploymentId: deployment.id, status: deployment.status, message: "Redeploy queued" },
      { status: 202 }
    );
  } catch (error) {
    const message =
      error instanceof SiteError || error instanceof GhError ? error.message : "Could not start the redeployment";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
