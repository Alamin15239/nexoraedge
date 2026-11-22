/* Per-site environment variables (Vercel-style): full CRUD, stored in PostgreSQL,
   injected into NexoraEdge remote builds on GitHub Actions at build time. */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import type { SiteEnvVarItem } from "@/lib/types";
import { encryptSecret, isEncryptedSecret } from "@/lib/secrets";

export const dynamic = "force-dynamic";

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VARS = 50;
const MAX_VALUE_LENGTH = 4000;

function toEnvVarItem(v: {
  id: string;
  siteId: string;
  key: string;
  value: string;
  isSecret: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SiteEnvVarItem {
  return {
    id: v.id,
    siteId: v.siteId,
    key: v.key,
    // Secret values are write-only: never return them to browser clients.
    value: v.isSecret ? "" : v.value,
    isSecret: v.isSecret,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  const vars = await db.siteEnvVar.findMany({
    where: { siteId: id },
    orderBy: { key: "asc" },
  });
  // Upgrade legacy plaintext secret values when the owner next opens settings.
  for (const variable of vars) {
    if (variable.isSecret && !isEncryptedSecret(variable.value)) {
      await db.siteEnvVar.updateMany({
        where: { id: variable.id },
        data: { value: encryptSecret(variable.value) },
      });
    }
  }
  return NextResponse.json({ envVars: vars.map(toEnvVarItem) });
}

/** Add or update one variable (upsert on key, like re-saving in Vercel). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  let body: { key?: unknown; value?: unknown; isSecret?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const key = typeof body?.key === "string" ? body.key.trim() : "";
  const value = typeof body?.value === "string" ? body.value : "";
  const isSecret = body?.isSecret === true;

  if (!KEY_PATTERN.test(key)) {
    return NextResponse.json(
      { error: "Key must contain only letters, digits and underscores, and start with a letter or underscore" },
      { status: 400 }
    );
  }
  if (/^(GITHUB_|RUNNER_|ACTIONS_)/i.test(key) || ["NODE_OPTIONS", "HOME", "PATH", "__proto__", "constructor", "prototype"].includes(key)) {
    return NextResponse.json({ error: "This environment-variable name is reserved by the build runner" }, { status: 400 });
  }
  if (value.includes("\0")) {
    return NextResponse.json({ error: "Value cannot contain a null character" }, { status: 400 });
  }
  if (value.length === 0) {
    return NextResponse.json({ error: "Value cannot be empty" }, { status: 400 });
  }
  if (value.length > MAX_VALUE_LENGTH) {
    return NextResponse.json({ error: `Value is too long (max ${MAX_VALUE_LENGTH} characters)` }, { status: 400 });
  }

  const existing = await db.siteEnvVar.findUnique({
    where: { siteId_key: { siteId: id, key } },
    select: { id: true },
  });
  if (!existing && (await db.siteEnvVar.count({ where: { siteId: id } })) >= MAX_VARS) {
    return NextResponse.json({ error: `Variable limit reached (${MAX_VARS} per site)` }, { status: 400 });
  }

  const saved = await db.siteEnvVar.upsert({
    where: { siteId_key: { siteId: id, key } },
    create: { siteId: id, key, value: isSecret ? encryptSecret(value) : value, isSecret },
    update: { value: isSecret ? encryptSecret(value) : value, isSecret },
  });

  return NextResponse.json({ envVar: toEnvVarItem(saved) }, { status: existing ? 200 : 201 });
}
