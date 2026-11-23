import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getSessionUser } from "@/lib/auth";
import { isValidDomain, normalizeDomain, reservedDomainProblem } from "@/lib/domains";
import { getHostingProviderForProjectProvisioning } from "@/lib/providers/registry";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";
import { providerDomainPreparationProblem } from "@/lib/providers/domain-preparation";

export const dynamic = "force-dynamic";

/**
 * Attach an already Nexora-verified custom domain to a pre-provisioned Vercel
 * project and return Vercel's DNS guidance. This is preparation only:
 * it does not change the site's hostingProvider, DNS, or customer traffic.
 */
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
  if (!siteId || siteId.length > 128) {
    return NextResponse.json({ error: "A valid siteId is required" }, { status: 400 });
  }
  if (!isValidDomain(domain)) {
    return NextResponse.json({ error: "A valid custom domain is required" }, { status: 400 });
  }
  const reserved = reservedDomainProblem(domain);
  if (reserved) return NextResponse.json({ error: reserved }, { status: 400 });

  const db = getDb();
  await ensureSitesSchema(db);
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  const domainRow = await db.siteDomain.findUnique({
    where: { domain },
    select: { id: true, siteId: true, status: true },
  });
  const preparationProblem = providerDomainPreparationProblem({
    hostingProvider: site.hostingProvider,
    providerProjectId: site.providerProjectId,
    domainSiteId: domainRow?.siteId ?? null,
    domainStatus: domainRow?.status ?? null,
  }, site.id);
  if (preparationProblem) {
    return NextResponse.json({ error: preparationProblem }, { status: 409 });
  }

  let provider;
  try {
    provider = getHostingProviderForProjectProvisioning("vercel");
  } catch {
    return NextResponse.json({ error: "Provider project provisioning is disabled" }, { status: 403 });
  }

  try {
    const existingDomains = await provider.listDomains(site.providerProjectId);
    const attached = existingDomains.find((item) => item.name.toLowerCase() === domain)
      ?? await provider.addDomain(site.providerProjectId, domain);
    const dns = await getVercelDomainDnsConfiguration(domain);
    return NextResponse.json({
      domain: attached.name,
      verified: attached.verified ?? false,
      dns,
      trafficChanged: false,
      hostingProviderChanged: false,
      instructions: "Update DNS only after reviewing the returned Vercel records. Nexora continues serving this site until a separately tested activation and routing change is completed.",
    }, { status: 200 });
  } catch {
    return NextResponse.json({
      error: "Could not complete provider domain preparation. The provider attachment may already exist; retry to inspect DNS. Nexora DNS and customer traffic were not changed.",
    }, { status: 502 });
  }
}
