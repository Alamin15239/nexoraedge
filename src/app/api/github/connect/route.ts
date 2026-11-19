import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { validateToken, validateUsername, GhError } from "@/lib/github";

export const dynamic = "force-dynamic";

/**
 * Connect GitHub:
 * - with a personal access token  → validated against /user, stored (enables private repos)
 * - with a username only          → validated against /users/:name (public repos only)
 * The token itself is never returned to the client.
 */
export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { token?: string; username?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const token = (body.token ?? "").trim();
  const username = (body.username ?? "").trim();

  if (!token && !username) {
    return NextResponse.json({ error: "Enter your GitHub username or a personal access token" }, { status: 400 });
  }

  const db = getDb();
  await ensureSitesSchema(db);

  try {
    if (token) {
      const account = await validateToken(token);
      await db.githubToken.upsert({
        where: { userId: sessionUser.id },
        create: { userId: sessionUser.id, token, ghUser: account.login },
        update: { token, ghUser: account.login },
      });
      return NextResponse.json({ connected: true, ghUser: account.login, hasPrivateAccess: true });
    }
    const account = await validateUsername(username);
    return NextResponse.json({ connected: true, ghUser: account.login, hasPrivateAccess: false });
  } catch (error) {
    const message = error instanceof GhError ? error.message : "Could not verify the GitHub account";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/** Disconnect: forget the stored token. */
export async function DELETE() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  await ensureSitesSchema(db);
  await db.githubToken.deleteMany({ where: { userId: sessionUser.id } });
  return NextResponse.json({ connected: false });
}
