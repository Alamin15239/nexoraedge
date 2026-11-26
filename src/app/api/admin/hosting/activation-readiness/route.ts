import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getHostingProviderForProjectProvisioning } from "@/lib/providers/registry";
import { normalizeDomain, isValidDomain } from "@/lib/domains";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";
import { providerDomainReadiness } from "@/lib/providers/domain-readiness";
import { providerActivationReadiness } from "@/lib/providers/activation-readiness";
import { normalizeProviderDeploymentUrl, probeProviderDeployment } from "@/lib/providers/sync-deployment";
import { probeVerifiedProductionAlias } from "@/lib/providers/manual-rollback";

export const dynamic = "force-dynamic";

/**
 * Last-moment, read-only activation gate. It rechecks the exact preview and
 * domain but deliberately does not promote deployments, assign domains,
 * update hostingProvider, change DNS, or route customer traffic.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { siteId?: string; deploymentId?: string; domain?: string };
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const deploymentId = typeof body.deploymentId === "string" ? body.deploymentId.trim() : "";
  const domain = normalizeDomain(typeof body.domain === "string" ? body.domain : "");
  if (!siteId || siteId.length > 128 || !/^dpl_[a-zA-Z0-9]+$/.test(deploymentId) || !isValidDomain(domain)) {
    return NextResponse.json({ error: "A valid siteId, preview deploymentId, and domain are required" }, { status: 400 });
  }

  const db = getDb();
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, status: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.status === "SUSPENDED") return NextResponse.json({ error: "Suspended sites cannot be activated" }, { status: 409 });
  if (site.hostingProvider !== "nexora-static" || !site.providerProjectId) {
    return NextResponse.json({ error: "Site is not in the eligible Nexora-hosted pre-activation state" }, { status: 409 });
  }

  const domainRow = await db.siteDomain.findUnique({
    where: { domain },
    select: { siteId: true, status: true },
  });
  if (!domainRow || domainRow.siteId !== site.id || !["VERIFIED", "ACTIVE"].includes(domainRow.status)) {
    return NextResponse.json({ error: "Domain must belong to this site and already be verified by Nexora" }, { status: 409 });
  }

  let provider;
  try { provider = getHostingProviderForProjectProvisioning("vercel"); } catch {
    return NextResponse.json({ error: "Provider project provisioning is disabled" }, { status: 403 });
  }

  try {
    const deployment = await provider.getDeployment(deploymentId);
    if (deployment.projectId !== site.providerProjectId || deployment.target !== "preview") {
      return NextResponse.json({ error: "The selected deployment is not a preview belonging to this site's provider project" }, { status: 409 });
    }

    const previewUrl = normalizeProviderDeploymentUrl(deployment.url);
    const preview = deployment.readyState === "READY" && previewUrl
      ? await probeProviderDeployment(previewUrl)
      : { healthy: false, status: null };
    const domains = await provider.listDomains(site.providerProjectId);
    const attached = domains.find((item) => item.name.toLowerCase() === domain);
    const dns = await getVercelDomainDnsConfiguration(domain);
    const tls = await probeVerifiedProductionAlias(domain, [domain]);
    const domainReadiness = providerDomainReadiness({
      attached: Boolean(attached),
      providerVerified: attached?.verified === true,
      dnsMisconfigured: dns.misconfigured,
      tlsHealthy: tls.healthy,
    });
    const readiness = providerActivationReadiness(preview.healthy, domainReadiness);

    return NextResponse.json({
      siteId,
      deploymentId,
      previewUrl,
      providerStatus: deployment.readyState,
      previewHealthy: preview.healthy,
      healthStatus: preview.status,
      domain,
      domainReady: domainReadiness.readyToActivate,
      customDomainHttpsHealthy: tls.healthy,
      customDomainHttpsStatus: tls.status,
      readyToActivate: readiness.readyToActivate,
      reasons: readiness.reasons,
      requiresSeparateExplicitApproval: true,
      trafficChanged: false,
      hostingProviderChanged: false,
      dnsChanged: false,
      instructions: "Read-only final readiness check. A separate explicit approval and controlled cutover are still required; this operation made no production changes.",
    });
  } catch {
    return NextResponse.json({ error: "Final readiness could not be verified. No promotion, DNS update, or customer traffic change was performed." }, { status: 502 });
  }
}
