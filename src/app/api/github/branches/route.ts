import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getUserToken, listBranches, GhError } from "@/lib/github";

export const dynamic = "force-dynamic";

/** Branch list for owner/repo (real GitHub data). */
export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const owner = req.nextUrl.searchParams.get("owner")?.trim() ?? "";
  const repo = req.nextUrl.searchParams.get("repo")?.trim() ?? "";
  if (!owner || !repo) {
    return NextResponse.json({ error: "owner and repo are required" }, { status: 400 });
  }

  const db = getDb();
  await ensureSitesSchema(db);

  try {
    const token = await getUserToken(db, sessionUser.id).catch(() => null);
    const branches = await listBranches(owner, repo, token);
    return NextResponse.json({ branches });
  } catch (error) {
    const message =
      error instanceof GhError
        ? error.status === 404
          ? `Repository ${owner}/${repo} not found (or is private without a connected token)`
          : error.message
        : "Could not load branches from GitHub";
    return NextResponse.json({ error: message }, { status: error instanceof GhError && error.status === 404 ? 404 : 502 });
  }
}
