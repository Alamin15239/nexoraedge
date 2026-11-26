import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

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

/** Reject non-global IP ranges before making a server-side HTTPS request. */
export function isPublicRollbackProbeAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const octets = address.split(".").map(Number);
    const [a, b, c] = octets;
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family === 6) {
    const normalized = address.toLowerCase().split("%")[0];
    // Only global-unicast 2000::/3 is accepted. Exclude documentation,
    // transition, and benchmarking ranges that are not public endpoints.
    if (!normalized.startsWith("2") && !normalized.startsWith("3")) return false;
    if (normalized.startsWith("2001:") && (normalized.startsWith("2001:0:") || normalized.startsWith("2001:1:") || normalized.startsWith("2001:2:") || normalized.startsWith("2001:10:") || normalized.startsWith("2001:20:") || normalized.startsWith("2001:db8:"))) return false;
    if (normalized.startsWith("2002:") || normalized.startsWith("3fff:")) return false;
    return true;
  }
  return false;
}

/**
 * Probe an exact verified domain over HTTPS without following redirects.
 * DNS answers are checked and pinned into the TLS request to prevent private
 * address access and DNS-rebinding between validation and connection.
 */
export async function probeVerifiedProductionAlias(alias: string, expectedDomains: string[]): Promise<{ healthy: boolean; status: number | null }> {
  const hostname = alias.trim().toLowerCase().replace(/\.$/, "");
  if (!matchingVerifiedProductionAliases(expectedDomains, [hostname]).includes(hostname)) return { healthy: false, status: null };
  try {
    const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => !isPublicRollbackProbeAddress(entry.address))) {
      return { healthy: false, status: null };
    }
    const pinned = addresses[0];
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (result: { healthy: boolean; status: number | null }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const pinnedLookup = ((_: string, __: unknown, callback: (error: NodeJS.ErrnoException | null, address: string, family: number) => void) => {
        callback(null, pinned.address, pinned.family);
      }) as LookupFunction;
      const request = httpsRequest({
        hostname,
        servername: hostname,
        path: "/",
        method: "HEAD",
        headers: { accept: "text/html,*/*;q=0.8" },
        lookup: pinnedLookup,
        rejectUnauthorized: true,
        timeout: 10_000,
      }, (response) => {
        const status = response.statusCode ?? null;
        finish({ healthy: status !== null && status >= 200 && status < 300, status });
        response.destroy();
      });
      request.on("timeout", () => request.destroy(new Error("Production health probe timed out")));
      request.on("error", () => finish({ healthy: false, status: null }));
      request.end();
    });
  } catch {
    return { healthy: false, status: null };
  }
}
