/* GitHub App install callback (public): GitHub redirects here after the user
   installs the app, carrying installation_id + the signed state that binds
   the installation to a Nexora user. We record the installation and bounce
   back to the dashboard, which now lists the installed repos automatically. */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { convertManifestCode, createInstallState, getInstallationAccount, GithubAppError, verifyInstallState } from "@/lib/github-app";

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
  const code = params.get("code");
  const installationId = params.get("installation_id");
  const state = params.get("state");
  const uid = params.get("uid");

  const db = getDb();
  await ensureSitesSchema(db);

  // Manifest-flow return: GitHub created the app and posts the credentials
  // back as `code`. Exchange them, store the config, then continue the
  // STANDARD flow: straight to the install page to pick repositories
  // (the setup callback records the installation when they click Install).
  if (code) {
    // The manifest callback must be bound to the authenticated installer.
    // Never trust the uid query parameter by itself: it is user-controlled.
    const stateUserId = await verifyInstallState(state);
    if (!stateUserId || (uid && uid !== stateUserId)) {
      return errorPage("The GitHub setup session is invalid or expired. Start again from your NexoraEdge dashboard.");
    }
    try {
      const { slug } = await convertManifestCode(db, code, stateUserId);
      const installState = await createInstallState(stateUserId);
      return NextResponse.redirect(
        `https://github.com/apps/${slug}/installations/new?state=${encodeURIComponent(installState)}`,
        302
      );
    } catch (error) {
      console.error("github app manifest conversion failed:", error);
      const message = error instanceof Error ? error.message : "Could not create the GitHub App.";
      return errorPage(message);
    }
  }

  if (!installationId || !/^\d+$/.test(installationId)) {
    return errorPage("GitHub did not send an installation id — was the app installed correctly?");
  }

  const userId =
    (await verifyInstallState(state)) ?? (await configCreatorId(db)) ?? (await matchUserByInstallationAccount(db, installationId));
  if (!userId) {
    // Cannot bind the installation to a user — send them to the dashboard.
    return NextResponse.redirect(new URL("/", req.url), 302);
  }

  try {
    const accountLogin = await getInstallationAccount(db, installationId);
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

/** The user that created the app via the manifest flow — binds stateless setup redirects. */
async function configCreatorId(db: ReturnType<typeof getDb>): Promise<string | null> {
  const config = await db.githubAppConfig.findFirst({ select: { createdBy: true } }).catch(() => null);
  return config?.createdBy ?? null;
}

/**
 * Last-resort binding for stateless setup redirects: match the installation's
 * account login against the GitHub account the user connected (GithubToken).
 */
async function matchUserByInstallationAccount(db: ReturnType<typeof getDb>, installationId: string): Promise<string | null> {
  try {
    const login = await getInstallationAccount(db, installationId);
    if (!login) return null;
    const tokens = await db.githubToken.findMany({ select: { userId: true, ghUser: true } });
    const match = tokens.find((t) => t.ghUser.toLowerCase() === login.toLowerCase());
    return match?.userId ?? null;
  } catch {
    return null;
  }
}
