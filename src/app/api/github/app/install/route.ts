/* GitHub App install kickoff: authenticated redirect to GitHub's install page
   with a signed state that binds the installation to this Nexora user. */

import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { appConfigured, appSlug, createInstallState, GithubAppError } from "@/lib/github-app";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    if (!appConfigured()) {
      return NextResponse.json({ error: "The GitHub App is not configured on the platform yet." }, { status: 400 });
    }
    const db = getDb();
    await ensureSitesSchema(db);
    const state = await createInstallState(sessionUser.id);
    const slug = appSlug();
    return NextResponse.redirect(
      `https://github.com/apps/${slug}/installations/new?state=${encodeURIComponent(state)}`,
      302
    );
  } catch (error) {
    const message = error instanceof GithubAppError ? error.message : "Could not start the GitHub App installation.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
