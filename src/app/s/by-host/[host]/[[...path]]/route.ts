/* Custom-domain serving. Provider-managed domains are proxied through the
   same guarded provider path when DNS still points at Nexora. Domains pointed
   directly at the provider are served by the provider itself. */
import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { normalizeDomain } from "@/lib/domains";
import { serveProviderSite, serveSiteFiles, siteNotFound } from "@/lib/site-serving";

export const dynamic = "force-dynamic";

function domainPending(domain: string): Response {
  const safeDomain = domain.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
  return new Response(
    `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center;max-width:34rem;padding:1rem"><h1>Domain connected</h1><p><strong>${safeDomain}</strong> is added to NexoraEdge but its DNS records have not been verified yet.</p><p>Add the records shown in your NexoraEdge dashboard — the check runs automatically.</p></div></body></html>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ host: string; path?: string[] }> }) {
  const { host: rawHost, path } = await ctx.params;
  // Route params are already decoded by Next.js. Avoid a second decode pass.
  const domain = normalizeDomain(rawHost);
  const db = getDb();
  await ensureSitesSchema(db);

  const row = await db.siteDomain.findUnique({
    where: { domain },
    select: {
      id: true,
      status: true,
      siteId: true,
      site: { select: { name: true, status: true, hostingProvider: true } },
    },
  });
  if (!row || (row.status !== "VERIFIED" && row.status !== "ACTIVE")) return domainPending(domain);
  if (row.site.status !== "ACTIVE") return siteNotFound(row.site.name);

  if (row.site.hostingProvider === "vercel") {
    return serveProviderSite(db, row.siteId, path ?? [], req.url, row.site.name);
  }

  if (row.status === "VERIFIED") {
    await db.siteDomain.update({ where: { id: row.id }, data: { status: "ACTIVE", dnsError: null } }).catch(() => undefined);
  }
  return serveSiteFiles(db, row.siteId, path ?? [], row.site.name);
}
