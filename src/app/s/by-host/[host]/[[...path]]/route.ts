/* Custom-domain serving: middleware rewrites requests with a foreign Host
   header to /s/by-host/<host>/..., and this route maps the host to a verified
   SiteDomain and serves that site's files.

   The first real request also flips the domain VERIFIED → ACTIVE, so the
   dashboard shows the domain as genuinely live without any manual step. */

import { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { normalizeDomain } from "@/lib/domains";
import { serveSiteFiles } from "@/lib/site-serving";
import { serveContainerSite } from "@/lib/container-serving";

export const dynamic = "force-dynamic";

function domainPending(domain: string): Response {
  return new Response(
    `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center;max-width:34rem;padding:1rem"><h1>Domain connected</h1><p><strong>${domain}</strong> is added to NexoraEdge but its DNS records have not been verified yet.</p><p>Add the records shown in your NexoraEdge dashboard — the check runs automatically.</p></div></body></html>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

function siteNotLive(siteName: string): Response {
  return new Response(
    `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center"><h1>404</h1><p>Container app <strong>${siteName}</strong> is not live yet.</p></div></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ host: string; path?: string[] }> }) {
  const { host: rawHost, path } = await ctx.params;
  const domain = normalizeDomain(decodeURIComponent(rawHost));
  const db = getDb();
  await ensureSitesSchema(db);

  const row = await db.siteDomain.findUnique({
    where: { domain },
    select: { id: true, status: true, siteId: true, site: { select: { name: true, status: true, runtime: true } } },
  });
  if (!row || (row.status !== "VERIFIED" && row.status !== "ACTIVE")) return domainPending(domain);

  // Container sites (phase 2): LIVE → boot-on-request + proxy through the ALB.
  if (row.site.runtime === "CONTAINER") {
    if (row.site.status !== "LIVE") return siteNotLive(row.site.name);
    return serveContainerSite(db, req, row.siteId, row.site.name);
  }

  if (row.site.status !== "ACTIVE") return serveSiteFiles(db, row.siteId, path ?? [], row.site.name);

  // First real traffic on a VERIFIED domain — mark it ACTIVE.
  if (row.status === "VERIFIED") {
    await db.siteDomain
      .update({ where: { id: row.id }, data: { status: "ACTIVE", dnsError: null } })
      .catch(() => undefined);
  }

  return serveSiteFiles(db, row.siteId, path ?? [], row.site.name);
}
