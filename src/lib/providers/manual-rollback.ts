export interface ManualRollbackSite {
  status: string;
  hostingProvider: string;
  providerProjectId: string | null;
}
export interface ManualRollbackTarget {
  id: string;
  status: string;
  hostingProvider: string;
  providerTarget: string | null;
  providerDeploymentId: string | null;
}
export function manualRollbackEligibility(input: {
  site: ManualRollbackSite;
  target: ManualRollbackTarget;
  latestProductionDeploymentId: string | null;
}): string | null {
  const { site, target, latestProductionDeploymentId } = input;
  if (site.status === "SUSPENDED") return "Suspended sites cannot be rolled back.";
  if (site.hostingProvider !== "vercel" || !site.providerProjectId) return "The site is not assigned to an eligible Vercel project.";
  if (target.hostingProvider !== "vercel" || target.status !== "SUCCESS" || target.providerTarget !== "production" || !target.providerDeploymentId) {
    return "Rollback target must be a successful, provider-backed production deployment.";
  }
  if (target.id === latestProductionDeploymentId) return "The latest successful production deployment is already active; choose an older release.";
  return null;
}

/** Return only exact, normalized aliases both owned by the site and assigned to the deployment. */
export function matchingVerifiedProductionAliases(expectedDomains: string[], assignedAliases: string[]): string[] {
  const expected = new Set(expectedDomains.map((domain) => domain.trim().toLowerCase().replace(/\.$/, "")));
  return [...new Set(assignedAliases.map((alias) => alias.trim().toLowerCase().replace(/\.$/, "")))]
    .filter((alias) => expected.has(alias) && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(alias) && !alias.includes(".."));
}

/** Probe only a domain already matched against this site's verified domain allowlist. */
export async function probeVerifiedProductionAlias(alias: string, expectedDomains: string[]): Promise<{ healthy: boolean; status: number | null }> {
  const hostname = alias.trim().toLowerCase().replace(/\.$/, "");
  if (!matchingVerifiedProductionAliases(expectedDomains, [hostname]).includes(hostname)) return { healthy: false, status: null };
  const url = new URL(`https://${hostname}/`);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { range: "bytes=0-0", accept: "text/html,*/*;q=0.8" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const healthy = response.status >= 200 && response.status < 300;
    await response.body?.cancel().catch(() => undefined);
    return { healthy, status: response.status };
  } catch {
    return { healthy: false, status: null };
  }
}
