/* GitHub App install callback (public): GitHub redirects here after the user
   installs the app, carrying installation_id + the signed state that binds
   the installation to a Nexora user. We record the installation and bounce
   back to the dashboard, which now lists the installed repos automatically. */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getInstallationAccount, GithubAppError, verifyInstallState } from "@/lib/github-app";

export const dynamic = "force-dynamic";

function errorPage(message: string): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>GitHub App</title></head>` +
      `<body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
      `<div style="text-align:center;max-width:36rem;padding:1rem"><h1 style="font-weight:500">GitHub App setup failed</h1>` +
      `<p style="color:#9fb0d0">${message}</p>` +
      `<p style="color:#69789c">Go back to the NexoraEdge dashboard and try the Install button again.</p></div></body></html>`,
    { status: 400, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const installationId = params.get("installation_id");
  const state = params.get("state");

  if (!installationId || !/^\d+$/.test(installationId)) {
    return errorPage("GitHub did not send an installation id — was the app installed correctly?");
  }
  const db = getDb();
  await ensureSitesSchema(db);

  const userId = await verifyInstallState(state);
  if (!userId) {
    return errorPage(
      "The install link expired or was tampered with. Open the NexoraEdge dashboard and click the Install button again."
    );
  }

  try {
    const accountLogin = await getInstallationAccount(installationId);
    await db.githubInstallation.upsert({
      where: { userId },
      create: { userId, installationId, accountLogin },
      update: { installationId, accountLogin },
    });
  } catch (error) {
    const message = error instanceof GithubAppError ? error.message : "Could not verify the installation with GitHub.";
    return errorPage(message);
  }

  return NextResponse.redirect(new URL("/", req.url), 302);
}
