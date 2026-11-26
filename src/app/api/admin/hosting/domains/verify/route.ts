import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getSessionUser } from "@/lib/auth";
import { normalizeDomain, isValidDomain } from "@/lib/domains";
import { getHostingProviderForProjectProvisioning } from "@/lib/providers/registry";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";
import { providerDomainReadiness } from "@/lib/providers/domain-readiness";
import { probeVerifiedProductionAlias } from "@/lib/providers/manual-rollback";

export const dynamic = "force-dynamic";

/** Read-only provider/DNS readiness check. This endpoint never activates traffic. */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { siteId?: string; domain?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const domain = normalizeDomain(typeof body.domain === "string" ? body.domain : "");
  if (!siteId || siteId.length > 128 || !isValidDomain(domain)) {
    return NextResponse.json({ error: "A valid siteId and domain are required" }, { status: 400 });
  }

  const db = getDb();
  await ensureSitesSchema(db);
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.hostingProvider !== "nexora-static" || !site.providerProjectId) {
    return NextResponse.json({ error: "Site is not in the eligible pre-activation state" }, { status: 409 });
  }

  const domainRow = await db.siteDomain.findUnique({
    where: { domain },
    select: { siteId: true, status: true },
  });
  if (!domainRow || domainRow.siteId !== site.id) {
    return NextResponse.json({ error: "Domain must belong to this site" }, { status: 409 });
  }

  try {
    const provider = getHostingProviderForProjectProvisioning("vercel");
    const domains = await provider.listDomains(site.providerProjectId);
    const attached = domains.find((item) => item.name.toLowerCase() === domain);
    const dns = await getVercelDomainDnsConfiguration(domain);
    const tls = await probeVerifiedProductionAlias(domain, [domain]);
    const readiness = providerDomainReadiness({
      attached: Boolean(attached),
      providerVerified: attached?.verified === true,
      dnsMisconfigured: dns.misconfigured,
      tlsHealthy: tls.healthy,
    });
    return NextResponse.json({
      domain,
      ...readiness,
      provider: { attached: Boolean(attached), verified: attached?.verified ?? false },
      dns,
      tls,
      trafficChanged: false,
      hostingProviderChanged: false,
    });
  } catch {
    return NextResponse.json({ error: "Provider readiness could not be checked. No traffic or DNS settings were changed." }, { status: 502 });
  }
}
