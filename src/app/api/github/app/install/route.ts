/* GitHub App install kickoff:
   - App already created (manifest flow done) → redirect to the install page.
   - No app yet → redirect to GitHub's manifest flow, which creates the app
     automatically (pre-filled) and bounces back with credentials. */

import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { appConfigured, buildManifest, createInstallState, getAppConfig, installFormHtml } from "@/lib/github-app";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);

  const config = await getAppConfig(db);
  if (config) {
    // App exists — send the owner to its AUTHENTICATED settings page
    // (github.com/settings/apps/<slug>), which always exists for the owner
    // and has the "Install App" button. Public /apps/<slug> pages can 404 —
    // never send users there.
    return NextResponse.redirect(`https://github.com/settings/apps/${config.slug}`, 302);
  }

  // First ever install: GitHub requires the manifest as a POSTed form field —
  // return the auto-submitting handoff page (Probot pattern).
  const manifest = buildManifest(sessionUser.id, req.nextUrl.origin);
  const state = await createInstallState(sessionUser.id);
  return new Response(installFormHtml(manifest, state), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
