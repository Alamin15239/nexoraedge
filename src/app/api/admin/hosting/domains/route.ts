import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { isValidDomain, normalizeDomain, reservedDomainProblem } from "@/lib/domains";
import { getHostingProviderForProjectProvisioning } from "@/lib/providers/registry";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";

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
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.hostingProvider !== "nexora-static") {
    return NextResponse.json({ error: "Provider-domain preparation is only allowed before provider activation" }, { status: 409 });
  }
  if (!site.providerProjectId) {
    return NextResponse.json({ error: "Provision the provider project before attaching a domain" }, { status: 409 });
  }

  const domainRow = await db.siteDomain.findUnique({
    where: { domain },
    select: { id: true, siteId: true, status: true },
  });
  if (!domainRow || domainRow.siteId !== site.id) {
    return NextResponse.json({ error: "Add and verify this domain on the Nexora site before provider preparation" }, { status: 409 });
  }
  if (domainRow.status !== "VERIFIED" && domainRow.status !== "ACTIVE") {
    return NextResponse.json({ error: "Verify the domain's existing Nexora DNS ownership before provider preparation" }, { status: 409 });
  }

  let provider;
  try {
    provider = getHostingProviderForProjectProvisioning("vercel");
  } catch {
    return NextResponse.json({ error: "Provider project provisioning is disabled" }, { status: 403 });
  }

  try {
    const attached = await provider.addDomain(site.providerProjectId, domain);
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
      error: "Could not attach or inspect the provider domain. No Nexora hosting or DNS settings were changed.",
    }, { status: 502 });
  }
}
