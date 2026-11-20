import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";

export const dynamic = "force-dynamic";

/** Current GitHub connection state for the signed-in user (never returns the token). */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  const row = await db.githubToken.findUnique({ where: { userId: sessionUser.id } }).catch(() => null);
  return NextResponse.json({
    connected: Boolean(row),
    ghUser: row?.ghUser ?? null,
    hasPrivateAccess: Boolean(row),
  });
}
