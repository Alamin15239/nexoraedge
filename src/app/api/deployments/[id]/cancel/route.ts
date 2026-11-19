import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";

export const dynamic = "force-dynamic";

const ACTIVE = new Set(["QUEUED", "BUILDING", "DEPLOYING"]);

/** Cancel an in-flight deployment. The runner checks between stages and aborts. */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const deployment = await db.deployment.findFirst({ where: { id, userId: sessionUser.id } });
  if (!deployment) return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
  if (!ACTIVE.has(deployment.status)) {
    return NextResponse.json({ error: `Deployment already ${deployment.status.toLowerCase()}` }, { status: 409 });
  }

  await db.deployment.update({ where: { id }, data: { status: "CANCELED", finishedAt: new Date() } });
  return NextResponse.json({ ok: true, status: "CANCELED" });
}
