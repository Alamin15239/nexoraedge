/* Detach the user's GitHub App installation locally (the installation itself
   is managed/uninstalled on GitHub). Repos stop listing until re-installed. */

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";

export const dynamic = "force-dynamic";

export async function DELETE() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  await db.githubInstallation.deleteMany({ where: { userId: sessionUser.id } });
  return NextResponse.json({ ok: true, appInstalled: false });
}
