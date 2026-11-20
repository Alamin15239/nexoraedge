/* Re-check one custom domain against live DNS ("Check now" button). */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { toSiteDomainItem, verifySiteDomain } from "@/lib/domains";

export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string; domainId: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, domainId } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  const domain = await db.siteDomain.findFirst({ where: { id: domainId, siteId: id }, select: { id: true } });
  if (!domain) return NextResponse.json({ error: "Domain not found" }, { status: 404 });

  const outcome = await verifySiteDomain(db, domain.id);
  if (!outcome) return NextResponse.json({ error: "Domain not found" }, { status: 404 });

  const updated = await db.siteDomain.findUnique({ where: { id: domain.id } });
  return NextResponse.json({ outcome, domain: updated ? toSiteDomainItem(updated) : null });
}
