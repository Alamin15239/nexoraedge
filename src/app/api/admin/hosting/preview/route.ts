import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getHostingProviderForProjectProvisioning } from "@/lib/providers/registry";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";
import { providerDomainReadiness } from "@/lib/providers/domain-readiness";
import { providerActivationReadiness } from "@/lib/providers/activation-readiness";
import { probeProviderDeployment, normalizeProviderDeploymentUrl } from "@/lib/providers/sync-deployment";

export const dynamic = "force-dynamic";

/**
 * Creates or checks an immutable Vercel preview while the customer site remains
 * served by Nexora. This endpoint never promotes, assigns domains, or changes DNS.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { siteId?: string; deploymentId?: string };
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  const deploymentId = typeof body.deploymentId === "string" ? body.deploymentId.trim() : "";
  if (!siteId || siteId.length > 128 || (deploymentId && !/^dpl_[a-zA-Z0-9]+$/.test(deploymentId))) {
    return NextResponse.json({ error: "A valid siteId and optional deploymentId are required" }, { status: 400 });
  }

  const db = getDb();
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, name: true, subdomain: true, status: true, hostingProvider: true, providerProjectId: true, providerProjectName: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.status === "SUSPENDED") return NextResponse.json({ error: "Suspended sites cannot be prepared for provider activation" }, { status: 409 });
  if (site.hostingProvider !== "nexora-static" || !site.providerProjectId) {
    return NextResponse.json({ error: "Preview checks require a provisioned provider project while the site is still served by Nexora" }, { status: 409 });
  }

  let provider;
  try { provider = getHostingProviderForProjectProvisioning("vercel"); } catch {
    return NextResponse.json({ error: "Provider project provisioning is disabled" }, { status: 403 });
  }

  try {
    let remote;
    if (deploymentId) {
      remote = await provider.getDeployment(deploymentId);
      if (remote.projectId !== site.providerProjectId || remote.target !== "preview") {
        return NextResponse.json({ error: "Preview deployment does not belong to this site's provider project" }, { status: 409 });
      }
    } else {
      const rows = await db.siteFile.findMany({
        where: { siteId },
        orderBy: { path: "asc" },
        select: { path: true, data: true, size: true },
        take: 401,
      });
      if (!rows.length || rows.length > 400 || !rows.some((row) => row.path.toLowerCase() === "index.html")) {
        return NextResponse.json({ error: "The current Nexora site snapshot must contain index.html and between 1 and 400 files" }, { status: 409 });
      }
      const totalBytes = rows.reduce((sum, row) => sum + row.size, 0);
      if (totalBytes > 6 * 1024 * 1024) {
        return NextResponse.json({ error: "The current site snapshot exceeds the 6 MB provider preview limit" }, { status: 413 });
      }
      remote = await provider.deployStaticFiles({
        projectId: site.providerProjectId,
        projectName: site.providerProjectName ?? site.subdomain,
        files: rows.map((row) => ({ path: row.path, content: new Uint8Array(Buffer.from(row.data, "base64")) })),
        target: "preview",
      });
    }

    const previewUrl = normalizeProviderDeploymentUrl(remote.url);
    if (!previewUrl) return NextResponse.json({ error: "Provider returned an invalid preview URL" }, { status: 502 });

    let previewHealthy = false;
    let healthStatus: number | null = null;
    if (remote.readyState === "READY") {
      const health = await probeProviderDeployment(previewUrl);
      previewHealthy = health.healthy;
      healthStatus = health.status;
    }

    const [siteDomains, providerDomains] = await Promise.all([
      db.siteDomain.findMany({
        where: { siteId, status: { in: ["VERIFIED", "ACTIVE"] } },
        select: { domain: true },
      }),
      provider.listDomains(site.providerProjectId),
    ]);
    let domainReady = false;
    const domainReasons: string[] = [];
    if (!siteDomains.length) domainReasons.push("Add and verify a custom domain on this site before activation.");
    for (const item of siteDomains) {
      const attached = providerDomains.find((entry) => entry.name.toLowerCase() === item.domain.toLowerCase());
      if (!attached) continue;
      const dns = await getVercelDomainDnsConfiguration(item.domain).catch(() => null);
      // Probe the exact customer hostname over HTTPS. The probe enforces public-IP
      // resolution, IP pinning, TLS validation, no redirects, and a 2xx response.
      const tls = await probeProviderDeployment(`https://${item.domain}`).catch(() => ({ healthy: false, status: null }));
      const readiness = providerDomainReadiness({
        attached: true,
        providerVerified: attached.verified === true,
        dnsMisconfigured: dns?.misconfigured ?? true,
        tlsHealthy: tls.healthy,
      });
      if (readiness.readyToActivate) { domainReady = true; break; }
      domainReasons.push(...readiness.reasons);
    }
    if (siteDomains.length && !domainReady && !domainReasons.length) {
      domainReasons.push("No verified custom domain is attached to the provider project.");
    }

    const domain = { readyToActivate: domainReady, reasons: [...new Set(domainReasons)] };
    const activation = providerActivationReadiness(previewHealthy, domain);
    const statusCode = remote.readyState === "READY" ? 200 : remote.readyState === "ERROR" || remote.readyState === "CANCELED" ? 409 : 202;
    return NextResponse.json({
      siteId,
      deploymentId: remote.id,
      previewUrl,
      providerStatus: remote.readyState,
      previewHealthy,
      healthStatus,
      domainReady,
      readyToActivate: activation.readyToActivate,
      reasons: activation.reasons,
      trafficChanged: false,
      hostingProviderChanged: false,
      instructions: "This is a preview-only check. Nexora remains the active host; no deployment was promoted and no customer DNS or traffic was changed.",
    }, { status: statusCode });
  } catch {
    return NextResponse.json({
      error: "Provider preview or readiness check failed. Nexora remains the active host; no promotion or DNS change was requested.",
    }, { status: 502 });
  }
}
