import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getUserToken, listPublicRepos, listReposForToken, GhError } from "@/lib/github";

export const dynamic = "force-dynamic";

/** List repositories: the connected token account when available, else a public profile. */
export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const owner = req.nextUrl.searchParams.get("owner")?.trim() ?? "";
  const db = getDb();
  await ensureSitesSchema(db);

  try {
    const token = await getUserToken(db, sessionUser.id).catch(() => null);
    if (token) {
      const repos = await listReposForToken(token);
      return NextResponse.json({ repos, scope: "token" });
    }
    if (!owner) {
      return NextResponse.json(
        { error: "Connect a GitHub account first — or pass ?owner=username to browse public repos" },
        { status: 400 }
      );
    }
    const repos = await listPublicRepos(owner);
    return NextResponse.json({ repos, scope: "public" });
  } catch (error) {
    const message = error instanceof GhError ? error.message : "Could not load repositories from GitHub";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
