/* Container runtime control (phase 2): manual Start/Stop for CONTAINER sites.
   Start = RunTask (the app boots, ~30–60s); Stop = deregister + StopTask
   (cost drops to $0 until the next visit/button). */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { SiteError } from "@/lib/sites";
import { bootSiteTask, stopSiteTask } from "@/lib/fargate";
import { AwsError } from "@/lib/aws";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.runtime !== "CONTAINER") {
    return NextResponse.json({ error: "This site is not a container app" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { action?: string } | null;
  const action = body?.action;

  try {
    if (action === "start") {
      const result = await bootSiteTask(db, id);
      return NextResponse.json({ ok: true, state: result.state, detail: result.detail ?? null });
    }
    if (action === "stop") {
      await stopSiteTask(db, id);
      return NextResponse.json({ ok: true, state: "STOPPED" });
    }
    return NextResponse.json({ error: "Invalid action — expected start or stop" }, { status: 400 });
  } catch (error) {
    const message = error instanceof AwsError || error instanceof SiteError ? error.message : "Runtime action failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
