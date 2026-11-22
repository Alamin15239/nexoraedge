import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getUserToken } from "@/lib/github";
import { cancelRemoteBuild } from "@/lib/remote-build";

export const dynamic = "force-dynamic";

const ACTIVE = ["QUEUED", "BUILDING"] as const;

/** Cancel an in-flight deployment. The runner checks between stages and aborts. */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const changed = await db.deployment.updateMany({
    where: { id, userId: sessionUser.id, status: { in: [...ACTIVE] } },
    data: { status: "CANCELED", finishedAt: new Date() },
  });
  if (changed.count !== 1) {
    const current = await db.deployment.findFirst({
      where: { id, userId: sessionUser.id },
      select: { status: true },
    });
    if (!current) return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
    return NextResponse.json({ error: `Deployment already ${current.status.toLowerCase()}` }, { status: 409 });
  }

  // Stop the matching GitHub Actions run when this was a remote build.
  // The database cancellation is authoritative even if GitHub is unavailable.
  const token = await getUserToken(db, sessionUser.id).catch(() => null);
  void cancelRemoteBuild(db, id, token).catch(() => undefined);
  return NextResponse.json({ ok: true, status: "CANCELED" });
}
