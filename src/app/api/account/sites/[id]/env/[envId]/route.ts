import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";

export const dynamic = "force-dynamic";

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string; envId: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, envId } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  const envVar = await db.siteEnvVar.findFirst({ where: { id: envId, siteId: id }, select: { id: true } });
  if (!envVar) return NextResponse.json({ error: "Variable not found" }, { status: 404 });

  await db.siteEnvVar.delete({ where: { id: envVar.id } });
  return NextResponse.json({ ok: true });
}
