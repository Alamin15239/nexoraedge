/* GitHub App install kickoff:
   - App already created (manifest flow done) → redirect to the install page.
   - No app yet → redirect to GitHub's manifest flow, which creates the app
     automatically (pre-filled) and bounces back with credentials. */

import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { appConfigured, buildManifest, createInstallState, getAppConfig } from "@/lib/github-app";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);

  const config = await getAppConfig(db);
  if (config) {
    const state = await createInstallState(sessionUser.id);
    return NextResponse.redirect(
      `https://github.com/apps/${config.slug}/installations/new?state=${encodeURIComponent(state)}`,
      302
    );
  }

  // First ever install: create the app automatically via the manifest flow.
  const manifest = buildManifest(sessionUser.id, req.nextUrl.origin);
  return NextResponse.redirect(
    `https://github.com/configurations/apps/new?state=${encodeURIComponent(JSON.stringify(manifest))}`,
    302
  );
}
