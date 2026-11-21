import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { appConfigured, findAndRecordInstallationForUser, getAppConfig } from "@/lib/github-app";

export const dynamic = "force-dynamic";

/** Current GitHub connection state for the signed-in user (never returns tokens). */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  const row = await db.githubToken.findUnique({ where: { userId: sessionUser.id } }).catch(() => null);
  let installation = await db.githubInstallation.findUnique({ where: { userId: sessionUser.id } }).catch(() => null);

  // Auto-bind: if the App exists but this user's installation isn't recorded
  // (e.g. they changed repo access on GitHub's Configure page, which does not
  // redirect to us), match the installation's account to their GitHub login.
  const config = await getAppConfig(db).catch(() => null);
  if (config && !installation && row?.ghUser) {
    await findAndRecordInstallationForUser(db, sessionUser.id).catch(() => undefined);
    installation = await db.githubInstallation.findUnique({ where: { userId: sessionUser.id } }).catch(() => null);
  }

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
