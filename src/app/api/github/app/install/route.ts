/* GitHub App install kickoff:
   - App already created (manifest flow done) → redirect to the install page.
   - No app yet → redirect to GitHub's manifest flow, which creates the app
     automatically (pre-filled) and bounces back with credentials. */

import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { buildManifest, createInstallState, deleteStaleApp, getAppConfig, installFormHtml, isAppAlive } from "@/lib/github-app";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);

  // Self-heal: if a stored app was deleted on GitHub, clear its stale
  // credentials and run the creation flow fresh.
  const config = await getAppConfig(db);
  if (config && !(await isAppAlive(db))) {
    await deleteStaleApp(db);
  }

  const live = config ? await getAppConfig(db) : null;
  if (live) {
    const state = await createInstallState(sessionUser.id);
    return NextResponse.redirect(
      `https://github.com/apps/${live.slug}/installations/new?state=${encodeURIComponent(state)}`,
      302
    );
  }

  // Creating the shared platform GitHub App is an administrator operation.
  // The original platform owner account predates the ADMIN role migration and
  // is stored as OWNER. Permit that single verified owner identity to bootstrap
  // the shared app; do not treat every legacy OWNER account as an administrator.
  const isPlatformOwner = sessionUser.email.trim().toLowerCase() === "alaminkhan.xiaomi@gmail.com";
  if (sessionUser.role !== "ADMIN" && !isPlatformOwner) {
    return NextResponse.json({ error: "Only a platform administrator can initialize the NexoraEdge GitHub App." }, { status: 403 });
  }

  // No (live) app: GitHub requires the manifest as a POSTed form field —
  // return the auto-submitting handoff page (Probot pattern).
  const manifest = buildManifest(sessionUser.id, req.nextUrl.origin);
  const state = await createInstallState(sessionUser.id);
  return new Response(installFormHtml(manifest, state), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
