import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { serveProviderSite, serveSiteFiles, siteNotFound } from "@/lib/site-serving";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ subdomain: string; path?: string[] }> }) {
  const { subdomain, path } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findUnique({
    where: { subdomain: subdomain.toLowerCase() },
    select: { id: true, name: true, status: true, hostingProvider: true },
  });
  if (!site) return siteNotFound();
  if (site.status !== "ACTIVE") return siteNotFound();

  if (site.hostingProvider === "vercel") {
    return serveProviderSite(db, site.id, path ?? [], req.url, site.name);
  }
  return serveSiteFiles(db, site.id, path ?? [], site.name);
}
