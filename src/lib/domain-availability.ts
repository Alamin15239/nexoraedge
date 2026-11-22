/* Real domain availability checks for serverless runtimes.
   Layer 1: RDAP against authoritative registries, discovered through the IANA
            bootstrap file and cached per runtime instance.
   Layer 2: rdap.org as a secondary bootstrap for TLDs missing from IANA.
   Layer 3: Google's DNS-over-HTTPS endpoint for confirmation and fallback.
   All network calls use fetch and do not require direct DNS socket access. */

export type AvailabilityStatus = "available" | "taken" | "unknown";
export type AvailabilityVia = "rdap" | "dns" | "rdap+dns";

export interface AvailabilityCheck {
  status: AvailabilityStatus;
  via: AvailabilityVia;
}

async function fetchWithTimeout(url: string, init?: RequestInit, ms = 10000): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

/* ---------- IANA RDAP bootstrap (per-isolate cache, 24 h) ---------- */

const BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;

let bootstrapCache: { map: Map<string, string[]>; fetchedAt: number } | null = null;
let bootstrapInFlight: Promise<Map<string, string[]>> | null = null;

async function loadBootstrap(): Promise<Map<string, string[]>> {
  if (bootstrapCache && Date.now() - bootstrapCache.fetchedAt < BOOTSTRAP_TTL_MS) {
    return bootstrapCache.map;
  }
  bootstrapInFlight ??= (async () => {
    try {
      const res = await fetchWithTimeout(BOOTSTRAP_URL, { headers: { accept: "application/json" } }, 12000);
      if (!res.ok) throw new Error(`IANA bootstrap HTTP ${res.status}`);
      const json = (await res.json()) as { services?: Array<[string[], string[]]> };
      const map = new Map<string, string[]>();
      for (const [tlds, urls] of json.services ?? []) {
        for (const tld of tlds) map.set(tld.toLowerCase(), urls);
      }
      bootstrapCache = { map, fetchedAt: Date.now() };
      return map;
    } catch (error) {
      console.warn("[domain-check] IANA bootstrap unavailable:", error instanceof Error ? error.message : error);
      return new Map<string, string[]>(); // not cached as success — retried next request
    } finally {
      bootstrapInFlight = null;
    }
  })();
  return bootstrapInFlight;
}

/* ---------- RDAP verdicts ---------- */

type RdapVerdict = "registered" | "not-found" | "error";

async function rdapQuery(url: string, timeoutMs = 10000, attempts = 2): Promise<RdapVerdict> {
  // One retry: when 12 TLDs are checked in parallel from a cold isolate,
  // some registries throttle the burst — a short backoff usually clears it.
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400));
    try {
      // Retries get a shorter leash so a hanging endpoint cannot stall the search.
      const res = await fetchWithTimeout(url, {
        redirect: "follow",
        headers: { accept: "application/rdap+json" },
      }, attempt === 0 ? timeoutMs : 6000);
      if (res.status === 200) return "registered";
      if (res.status === 404) return "not-found";
      // 429/5xx/odd codes — treat as failure of this endpoint, retry once
      continue;
    } catch {
      continue;
    }
  }
  return "error";
}

async function rdapStatus(domain: string, tld: string): Promise<RdapVerdict> {
  const tldKey = tld.replace(/^\./, "").toLowerCase();

  // Primary: authoritative registry endpoint from the IANA bootstrap.
  const bootstrap = await loadBootstrap();
  const registryUrls = bootstrap.get(tldKey) ?? [];
  let sawError = false;
  for (const base of registryUrls.slice(0, 2)) {
    const verdict = await rdapQuery(`${base.replace(/\/$/, "")}/domain/${encodeURIComponent(domain)}`);
    if (verdict !== "error") return verdict;
    sawError = true;
  }

  // Secondary: rdap.org bootstrap service (redirects to the registry).
  // Use a single attempt with a short timeout to keep availability checks bounded.
  const viaRdapOrg = await rdapQuery(`https://rdap.org/domain/${encodeURIComponent(domain)}`, 8000, 1);
  if (viaRdapOrg !== "error") return viaRdapOrg;

  if (sawError || registryUrls.length === 0) {
    console.warn(`[domain-check] RDAP unreachable for ${domain} (registry urls: ${registryUrls.length})`);
  }
  return "error";
}

/** NS lookup via Google's DNS-over-HTTPS endpoint. */
async function dnsHasNS(domain: string): Promise<"yes" | "nxdomain" | "unknown"> {
  try {
    const res = await fetchWithTimeout(
      `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=NS`,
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

/**
 * Decide availability for a single domain.
 * - RDAP registered → taken.
 * - RDAP 404 + DNS says the name does not exist → available (double-confirmed).
 * - RDAP 404 + DNS shows delegation → taken (registry RDAP likely incomplete).
 * - RDAP unreachable → DNS-only verdict when decisive, otherwise unknown.
 */
export async function checkDomainAvailability(name: string, tld: string): Promise<AvailabilityCheck> {
  const domain = `${name}${tld}`;
  const [rdap, dns] = await Promise.all([rdapStatus(domain, tld), dnsHasNS(domain)]);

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
