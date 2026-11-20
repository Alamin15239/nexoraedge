import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { serveSiteFiles, siteNotFound } from "@/lib/site-serving";
import { serveContainerSite } from "@/lib/container-serving";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ subdomain: string; path?: string[] }> }) {
  const { subdomain, path } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findUnique({
    where: { subdomain: subdomain.toLowerCase() },
    select: { id: true, name: true, status: true, runtime: true },
  });
  if (!site) return siteNotFound();

  // Container sites (phase 2): LIVE → boot-on-request + proxy through the ALB.
  if (site.runtime === "CONTAINER") {
    if (site.status !== "LIVE") return siteNotFound(site.name);
    return serveContainerSite(db, req, site.id, site.name);
  }

  if (site.status !== "ACTIVE") return siteNotFound();
  return serveSiteFiles(db, site.id, path ?? [], site.name);
}
