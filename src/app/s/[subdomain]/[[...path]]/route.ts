import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";

export const dynamic = "force-dynamic";

function notFound(siteName?: string) {
  const message = siteName
    ? `<h1>404</h1><p>Page not found on <strong>${siteName}</strong>.</p><p><a href="/s/${siteName}">Back to home page</a></p>`
    : "<h1>404</h1><p>No site lives at this address.</p>";
  return new Response(
    `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center">${message}</div></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ subdomain: string; path?: string[] }> }) {
  const { subdomain, path } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findUnique({
    where: { subdomain: subdomain.toLowerCase() },
    select: { id: true, name: true, status: true },
  });
  if (!site || site.status !== "ACTIVE") return notFound();

  const parts = (path ?? []).map((p) => decodeURIComponent(p)).filter((p) => p && p !== "." && p !== "..");
  const candidates: string[] = [];
  if (parts.length === 0) {
    candidates.push("index.html");
  } else {
    const joined = parts.join("/");
    candidates.push(joined, `${joined}/index.html`, `${joined}.html`);
  }

  for (const candidate of candidates) {
    const file = await db.siteFile.findUnique({
      where: { siteId_path: { siteId: site.id, path: candidate } },
      select: { data: true, contentType: true },
    });
    if (file) {
      const bytes = Buffer.from(file.data, "base64");
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "cache-control": "public, max-age=120",
          "x-served-by": "nexoraedge",
        },
      });
    }
  }

  const custom404 = await db.siteFile.findUnique({
    where: { siteId_path: { siteId: site.id, path: "404.html" } },
    select: { data: true, contentType: true },
  });
  if (custom404) {
    return new Response(Buffer.from(custom404.data, "base64"), {
      status: 404,
      headers: { "content-type": custom404.contentType, "cache-control": "public, max-age=120" },
    });
  }
  return notFound(site.name);
}
