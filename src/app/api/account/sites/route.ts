import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { deploySiteFromRepo, SiteError, slugifySubdomain, isValidSubdomain, toSiteItem } from "@/lib/sites";

export const dynamic = "force-dynamic";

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
  const subdomainInput = (body.subdomain ?? "").trim();
  if (subdomainInput) {
    const slug = slugifySubdomain(subdomainInput);
    if (!isValidSubdomain(slug)) {
      return NextResponse.json(
        { error: "Subdomain must be 3-30 characters: letters, numbers, hyphens" },
        { status: 400 }
      );
    }
  }

  const db = getDb();
  await ensureSitesSchema(db);
  try {
    const result = await deploySiteFromRepo(db, sessionUser.id, {
      repoInput,
      branch: body.branch?.trim() || undefined,
      subdomain: subdomainInput ? slugifySubdomain(subdomainInput) : undefined,
    });
    const site = await db.site.findUnique({ where: { subdomain: result.subdomain } });
    return NextResponse.json(
      {
        site: site ? toSiteItem(site) : null,
        deploy: result,
        message: `Deployed ${result.fileCount} files from ${result.branch} to /s/${result.subdomain}`,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof SiteError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("site deploy error", error);
    return NextResponse.json({ error: "Deployment failed — please try again" }, { status: 500 });
  }
}
