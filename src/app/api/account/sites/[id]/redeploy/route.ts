import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { deploySiteFromRepo, SiteError, toSiteItem } from "@/lib/sites";

export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  try {
    const result = await deploySiteFromRepo(db, sessionUser.id, {
      repoInput: site.repoUrl,
      branch: site.branch,
      subdomain: site.subdomain,
      siteId: site.id,
    });
    const updated = await db.site.findUnique({ where: { id: site.id } });
    return NextResponse.json({
      site: updated ? toSiteItem(updated) : null,
      deploy: result,
      message: `Redeployed ${result.fileCount} files from ${result.branch}`,
    });
  } catch (error) {
    const message = error instanceof SiteError ? error.message : "Redeployment failed — please try again";
    if (!(error instanceof SiteError)) console.error("site redeploy error", error);
    await db.site
      .update({ where: { id: site.id }, data: { status: "FAILED", lastError: message } })
      .catch(() => undefined);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
