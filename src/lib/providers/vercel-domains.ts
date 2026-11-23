import { getRuntimeEnv } from "@/lib/runtime-env";

const API_BASE = "https://api.vercel.com";

export interface VercelDomainDnsConfiguration {
  domain: string;
  misconfigured: boolean;
  recommendedA: string | null;
  recommendedCname: string | null;
  configuredBy: string | null;
}

/**
 * Read Vercel's domain configuration for a project-owned hostname.
 * This is deliberately read-only: it never changes DNS, project assignment,
 * domain ownership, or customer traffic routing.
 */
export async function getVercelDomainDnsConfiguration(
  domain: string
): Promise<VercelDomainDnsConfiguration> {
  const hostname = domain.trim().toLowerCase().replace(/\.$/, "");
  if (
    hostname.length > 253 ||
    !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)
  ) {
    throw new Error("A valid domain name is required.");
  }

  const token = getRuntimeEnv("VERCEL_TOKEN");
  const teamId = getRuntimeEnv("VERCEL_TEAM_ID");
  if (!token || !teamId) throw new Error("Vercel domain inspection is not configured.");

  const url = new URL(`/v6/domains/${encodeURIComponent(hostname)}/config`, API_BASE);
  url.searchParams.set("teamId", teamId);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Could not reach Vercel domain configuration API.");
  }

  const payload = await response.json().catch(() => null) as
    | { misconfigured?: unknown; recommendedIPv4?: unknown; recommendedCNAME?: unknown; configuredBy?: unknown; error?: { message?: unknown } }
    | null;
  if (!response.ok) {
    const message = typeof payload?.error?.message === "string" ? payload.error.message.slice(0, 240) : "Vercel domain inspection failed.";
    throw new Error(message);
  }
  if (!payload || typeof payload.misconfigured !== "boolean") {
    throw new Error("Vercel returned an incomplete domain configuration.");
  }

  return {
    domain: hostname,
    misconfigured: payload.misconfigured,
    recommendedA: typeof payload.recommendedIPv4 === "string" ? payload.recommendedIPv4 : null,
    recommendedCname: typeof payload.recommendedCNAME === "string" ? payload.recommendedCNAME.replace(/\.$/, "") : null,
    configuredBy: typeof payload.configuredBy === "string" ? payload.configuredBy : null,
  };
}
