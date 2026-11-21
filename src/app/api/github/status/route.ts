import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { appConfigured, getAppConfig } from "@/lib/github-app";

export const dynamic = "force-dynamic";

/** Current GitHub connection state for the signed-in user (never returns tokens). */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  const row = await db.githubToken.findUnique({ where: { userId: sessionUser.id } }).catch(() => null);
  const installation = await db.githubInstallation.findUnique({ where: { userId: sessionUser.id } }).catch(() => null);
  const config = await getAppConfig(db).catch(() => null);

  return NextResponse.json({
    connected: Boolean(row) || Boolean(installation),
    ghUser: row?.ghUser ?? installation?.accountLogin ?? null,
    hasPrivateAccess: Boolean(row) || Boolean(installation),
    appInstalled: Boolean(installation),
    appAccount: installation?.accountLogin ?? null,
    appConfigured: config !== null,
    appSlug: config?.slug ?? null,
  });
}
