/* Real domain availability checks for the Workers runtime.
   Layer 1: RDAP (rdap.org bootstrap → authoritative registry answer).
   Layer 2: DNS-over-HTTPS (Cloudflare) as confirmation and fallback.
   All network calls are plain fetch — no Node APIs, Workers-safe. */

export type AvailabilityStatus = "available" | "taken" | "unknown";
export type AvailabilityVia = "rdap" | "dns" | "rdap+dns";

export interface AvailabilityCheck {
  status: AvailabilityStatus;
  via: AvailabilityVia;
}

async function fetchWithTimeout(url: string, init?: RequestInit, ms = 7000): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

/** NS lookup via Cloudflare DNS-over-HTTPS. */
async function dnsHasNS(domain: string): Promise<"yes" | "nxdomain" | "unknown"> {
  try {
    const res = await fetchWithTimeout(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=NS`,
      { headers: { accept: "application/dns-json" } },
      6000
    );
    if (!res.ok) return "unknown";
    const json = (await res.json()) as { Status?: number; Answer?: Array<{ type: number }> };
    if (json.Status === 3) return "nxdomain"; // name does not exist at all
    const hasNS = (json.Answer ?? []).some((a) => a.type === 2);
    return hasNS ? "yes" : "unknown";
  } catch {
    return "unknown";
  }
}

/** RDAP lookup via rdap.org (redirects to the authoritative registry). */
async function rdapStatus(domain: string): Promise<"registered" | "not-found" | "error"> {
  try {
    const res = await fetchWithTimeout(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
      redirect: "follow",
      headers: { accept: "application/rdap+json" },
    });
    if (res.status === 200) return "registered";
    if (res.status === 404) return "not-found";
    return "error";
  } catch {
    return "error";
  }
}

/**
 * Decide availability for a single domain.
 * - RDAP registered → taken.
 * - RDAP 404 + DNS says the name does not exist → available (double-confirmed).
 * - RDAP 404 + DNS shows delegation → taken (registry RDAP likely incomplete).
 * - RDAP unreachable → DNS-only verdict when decisive, otherwise unknown.
 */
export async function checkDomainAvailability(name: string, tld: string): Promise<AvailabilityCheck> {
  const domain = `${name}${tld}`;
  const [rdap, dns] = await Promise.all([rdapStatus(domain), dnsHasNS(domain)]);

  if (rdap === "registered") return { status: "taken", via: "rdap" };

  if (rdap === "not-found") {
    if (dns === "nxdomain") return { status: "available", via: "rdap+dns" };
    if (dns === "yes") return { status: "taken", via: "dns" };
    return { status: "available", via: "rdap" };
  }

  // RDAP unavailable — fall back to DNS alone.
  if (dns === "yes") return { status: "taken", via: "dns" };
  if (dns === "nxdomain") return { status: "available", via: "dns" };
  return { status: "unknown", via: "dns" };
}
