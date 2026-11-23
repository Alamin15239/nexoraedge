import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { vercelHostingProvider } from "@/lib/providers/vercel";

export const dynamic = "force-dynamic";

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string; domainId: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, domainId } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true, hostingProvider: true, providerProjectId: true } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  const domain = await db.siteDomain.findFirst({ where: { id: domainId, siteId: id }, select: { id: true, domain: true } });
  if (!domain) return NextResponse.json({ error: "Domain not found" }, { status: 404 });

  if (site.hostingProvider === "vercel" && site.providerProjectId) {
    try {
      // Cleanup is allowed even if new customer hosting has since been disabled.
      const attached = await vercelHostingProvider.listDomains(site.providerProjectId);
      if (attached.some((item) => item.name.toLowerCase() === domain.domain.toLowerCase())) {
        await vercelHostingProvider.removeDomain(site.providerProjectId, domain.domain);
      }
    } catch {
      return NextResponse.json({ error: "Could not detach this domain from the hosting provider. The domain record was kept; try again." }, { status: 502 });
    }
  }

  await db.siteDomain.delete({ where: { id: domain.id } });
  return NextResponse.json({ ok: true });
}
