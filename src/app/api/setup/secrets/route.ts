import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

/* One-time bootstrap: stores Worker secrets in the production D1 database so
   the Cloudflare build container can apply them via scripts/apply-secrets.js
   (the build container already holds CLOUDFLARE_API_TOKEN).

   Lifecycle: use the form to store AUTH_SECRET + RESEND_API_KEY once the
   deploy command runs the apply script, then call DELETE (token required)
   and remove this route from the codebase. The repo is private, which is
   what makes embedding the token here acceptable. */

const SETUP_TOKEN = "e05f52b971e8893423ae8a36b7be1edd224384086c3d064f";

type DbClient = ReturnType<typeof getDb>;
type SecretRow = { name: string; value: string };

async function ensureTable(db: DbClient) {
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "worker_secrets" (
       "name" TEXT PRIMARY KEY,
       "value" TEXT NOT NULL,
       "updated_at" TEXT NOT NULL DEFAULT (datetime('now'))
     )`
  );
}

async function upsertSecret(db: DbClient, name: string, value: string) {
  await db.$executeRawUnsafe(
    `INSERT INTO "worker_secrets" ("name", "value") VALUES (?, ?)
     ON CONFLICT("name") DO UPDATE SET "value" = excluded."value", "updated_at" = datetime('now')`,
    name,
    value
  );
}

async function storedMap(db: DbClient) {
  const rows = await db.$queryRawUnsafe<SecretRow[]>(`SELECT "name", "value" FROM "worker_secrets"`);
  const names = new Set(rows.map((row) => row.name));
  return { AUTH_SECRET: names.has("AUTH_SECRET"), RESEND_API_KEY: names.has("RESEND_API_KEY") };
}

function formPage(tokenPrefill: string) {
  return new NextResponse(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NexoraEdge secret bootstrap</title>
<style>body{background:#090d18;color:#e8edf8;font-family:Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
.card{background:#111827;border:1px solid #263247;border-radius:16px;padding:32px;max-width:480px;width:100%}
h1{font-size:20px;margin:0 0 8px}p{color:#94a3b8;font-size:13px;line-height:1.5;margin:0 0 20px}
label{display:block;font-size:13px;margin:14px 0 6px;color:#cbd5e1}
input{width:100%;box-sizing:border-box;background:#0b1020;border:1px solid #263247;border-radius:9px;color:#e8edf8;padding:11px 12px;font-size:14px}
button{margin-top:22px;width:100%;background:#6d5dfc;color:white;border:0;border-radius:9px;padding:13px;font-size:15px;font-weight:bold;cursor:pointer}
code{color:#9aa7ff}</style></head>
<body><div class="card"><h1>Worker secret bootstrap</h1>
<p>Stores the two secrets in the production D1 database so the next Cloudflare build applies them to the Worker. Values are never echoed back.</p>
<form method="get" action="/api/setup/secrets">
<label>Setup token</label><input name="token" value="${tokenPrefill}" autocomplete="off">
<label>AUTH_SECRET (session-signing key)</label><input name="authSecret" type="password" autocomplete="off">
<label>RESEND_API_KEY (from resend.com/api-keys)</label><input name="resendKey" type="password" autocomplete="off">
<button>Store secrets</button></form></div></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const token = sp.get("token");

  if (token !== SETUP_TOKEN) {
    if (token === null) return formPage("");
    return NextResponse.json({ error: "Invalid setup token" }, { status: 403 });
  }

  try {
    const db = getDb();
    await ensureTable(db);

    const authSecret = sp.get("authSecret")?.trim();
    const resendKey = sp.get("resendKey")?.trim();

    if (authSecret) await upsertSecret(db, "AUTH_SECRET", authSecret);
    if (resendKey) await upsertSecret(db, "RESEND_API_KEY", resendKey);

    if (!authSecret && !resendKey) {
      return NextResponse.json({ stored: await storedMap(db) });
    }
    return NextResponse.json({
      ok: true,
      stored: await storedMap(db),
      note: "Next Cloudflare build with the apply-secrets deploy command will bind these to the Worker.",
    });
  } catch (error) {
    console.error("setup secrets error", error);
    return NextResponse.json({ error: "Could not store secrets" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (req.nextUrl.searchParams.get("token") !== SETUP_TOKEN) {
    return NextResponse.json({ error: "Invalid setup token" }, { status: 403 });
  }
  try {
    const db = getDb();
    await ensureTable(db);
    await db.$executeRawUnsafe(`DELETE FROM "worker_secrets"`);
    return NextResponse.json({ ok: true, stored: { AUTH_SECRET: false, RESEND_API_KEY: false } });
  } catch (error) {
    console.error("setup secrets delete error", error);
    return NextResponse.json({ error: "Could not delete secrets" }, { status: 500 });
  }
}
