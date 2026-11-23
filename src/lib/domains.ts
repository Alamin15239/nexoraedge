/* Custom-domain verification supports Nexora-routed and provider-managed DNS.
   Nexora-hosted sites use the platform CNAME/TXT challenge. Vercel-hosted sites
   use project attachment, provider ownership verification, and provider DNS state.
   Nexora DNS checks use DNS-over-HTTPS so they work in serverless runtimes. */

import type { PrismaClient } from "@prisma/client";
import type { SiteDomainItem, SiteDomainStatus } from "@/lib/types";
import { listVercelProjectDomains, verifyVercelProjectDomain } from "@/lib/providers/vercel";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";

export const CNAME_TARGET = "cname.nexoraedge.digital";
export const TXT_PREFIX = "_nexora-verify";
const DOH_TIMEOUT_MS = 8000;

/** Reserved hostnames that can never be claimed as custom domains. */
export function reservedDomainProblem(domain: string): string | null {
  const host = normalizeDomain(domain);
  if (!host) return null;
  if (host === "nexoraedge.digital" || host.endsWith(".nexoraedge.digital")) {
    return "nexoraedge.digital hostnames belong to the platform — use your own domain";
  }
  if (host.endsWith(".localhost")) {
    return "This hostname is reserved — use a domain you own";
  }
  return null;
}

/** Lowercase, strip scheme/paths/port, collapse trailing dots; "" when empty. */
export function normalizeDomain(input: string): string {
  let host = input.trim().toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  host = host.split("/")[0].split("?")[0].split("#")[0];
  host = host.replace(/:\d+$/, "");
  host = host.replace(/\.+$/, "").replace(/^\.+/, "");
  return host;
}

/** RFC-lean hostname check: labels of letters/digits/hyphens, no leading dash. */
export function isValidDomain(host: string): boolean {
  if (!host || host.length > 253) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  return labels.every(
    (l) => l.length > 0 && l.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)
  );
}

export function txtRecordName(domain: string): string {
  return `${TXT_PREFIX}.${domain}`;
}

export function txtRecordValue(token: string): string {
  return `nexora-verify=${token}`;
}

/* ---------- DoH ---------- */

interface DohAnswer {
  name: string;
  type: number;
  data: string;
}

interface DohResponse {
  Status: number;
  Answer?: DohAnswer[];
}

async function dohQuery(
  name: string,
  type: "CNAME" | "TXT"
): Promise<DohAnswer[] | null> {
  const resolvers = [
    `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
  ];
  for (const url of resolvers) {
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as DohResponse;
      if (data.Status === 0 && data.Answer) return data.Answer;
      if (data.Status === 3) return []; // NXDOMAIN — definitive negative
    } catch {
      // resolver failed — try the next one
    }
  }
  return null; // no resolver reachable
}

function unquoteTxt(data: string): string {
  const trimmed = data.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/"\s+"/g, ""); // multi-string TXT records
  }
  return trimmed;
}

export interface DnsProbeResult {
  reachable: boolean; // false = both DoH resolvers failed (try again later)
  method: "CNAME" | "TXT" | null;
  cnameFound: string | null;
  txtFound: boolean;
}

/** Check the DNS records for one hostname against the expected values. */
export async function probeDomainDns(domain: string, token: string): Promise<DnsProbeResult> {
  const result: DnsProbeResult = { reachable: false, method: null, cnameFound: null, txtFound: false };

  const cnameAnswers = await dohQuery(domain, "CNAME");
  if (cnameAnswers === null) return result;
  result.reachable = true;

  const cname = cnameAnswers.find((a) => a.type === 5);
  if (cname) {
    const target = cname.data.trim().toLowerCase().replace(/\.+$/, "");
    result.cnameFound = target;
    if (target === CNAME_TARGET) result.method = "CNAME";
  }

  const txtAnswers = await dohQuery(txtRecordName(domain), "TXT");
  if (txtAnswers) {
    const expected = txtRecordValue(token);
    result.txtFound = txtAnswers
      .filter((a) => a.type === 16)
      .some((a) => unquoteTxt(a.data).split(";").map((s) => s.trim()).includes(expected));
    if (result.txtFound && !result.method) result.method = "TXT";
  }

  return result;
}

/* ---------- verification state machine (DB row + DNS) ---------- */

export interface VerifyOutcome {
  domain: string;
  status: SiteDomainStatus;
  method: "CNAME" | "TXT" | null;
  message: string;
}

/**
 * Re-check one domain row against live DNS and persist the new status.
 * Called on add, on "Check now", and from the auto-verification loop.
 */
export async function verifySiteDomain(db: PrismaClient, domainId: string): Promise<VerifyOutcome | null> {
  const row = await db.siteDomain.findUnique({
    where: { id: domainId },
    include: { site: { select: { hostingProvider: true, providerProjectId: true } } },
  });
  if (!row) return null;

  const now = new Date();

  // Provider-hosted sites use the provider assignment and DNS state, not Nexora DNS.
  if (row.site.hostingProvider === "vercel") {
    if (!row.site.providerProjectId) {
      const message = "Vercel project is not configured for this site."; 
      await db.siteDomain.update({ where: { id: domainId }, data: { lastCheckedAt: now, dnsError: message } });
      return { domain: row.domain, status: row.status as SiteDomainStatus, method: null, message };
    }

    try {
      const [domains, dns] = await Promise.all([
        listVercelProjectDomains(row.site.providerProjectId),
        getVercelDomainDnsConfiguration(row.domain),
      ]);
      let attached = domains.find((item) => item.name.toLowerCase() === row.domain.toLowerCase());
      if (attached && attached.verified !== true && !dns.misconfigured) {
        try {
          await verifyVercelProjectDomain(row.site.providerProjectId, row.domain);
          const refreshed = await listVercelProjectDomains(row.site.providerProjectId);
          attached = refreshed.find((item) => item.name.toLowerCase() === row.domain.toLowerCase());
        } catch {
          // Keep the domain pending until Vercel confirms the ownership challenge.
        }
      }
      if (attached?.verified === true && !dns.misconfigured) {
        const status: SiteDomainStatus = row.status === "ACTIVE" ? "ACTIVE" : "VERIFIED";
        await db.siteDomain.update({
          where: { id: domainId },
          data: { status, recordType: null, dnsError: null, lastCheckedAt: now },
        });
        return {
          domain: row.domain, status, method: null,
          message: "Domain is attached to Vercel, provider-verified, and DNS is correctly configured.",
        };
      }

      const detail = !attached
        ? "Domain is not attached to the Vercel project yet."
        : attached.verified !== true
          ? "Vercel domain ownership verification is still pending."
          : "Vercel reports DNS is misconfigured. Check the recommended records in Vercel domain settings.";
      const broken = row.status === "VERIFIED" || row.status === "ACTIVE";
      const status: SiteDomainStatus = broken ? "FAILED" : "PENDING";
      await db.siteDomain.update({
        where: { id: domainId },
        data: { status, recordType: null, dnsError: detail, lastCheckedAt: now },
      });
      return { domain: row.domain, status, method: null, message: detail };
    } catch {
      const message = "Vercel domain verification is temporarily unavailable — will retry automatically.";
      await db.siteDomain.update({ where: { id: domainId }, data: { lastCheckedAt: now, dnsError: message } });
      return { domain: row.domain, status: row.status as SiteDomainStatus, method: null, message };
    }
  }

  const probe = await probeDomainDns(row.domain, row.verificationToken);

  if (!probe.reachable) {
    await db.siteDomain.update({
      where: { id: domainId },
      data: { lastCheckedAt: now, dnsError: "DNS resolvers unreachable — will retry automatically" },
    });
    return {
      domain: row.domain,
      status: row.status as SiteDomainStatus,
      method: null,
      message: "Could not reach the DNS resolvers — NexoraEdge will retry automatically",
    };
  }

  if (probe.method) {
    await db.siteDomain.update({
      where: { id: domainId },
      data: {
        status: row.status === "ACTIVE" ? "ACTIVE" : "VERIFIED",
        recordType: probe.method,
        dnsError: null,
        lastCheckedAt: now,
      },
    });
    const status: SiteDomainStatus = row.status === "ACTIVE" ? "ACTIVE" : "VERIFIED";
    return {
      domain: row.domain,
      status,
      method: probe.method,
      message: `Domain verified via ${probe.method} record`,
    };
  }

  const detail = probe.cnameFound
    ? `CNAME currently points to ${probe.cnameFound} (expected ${CNAME_TARGET})`
    : "No CNAME or verification TXT record found yet";
  const broken = row.status === "VERIFIED" || row.status === "ACTIVE";
  await db.siteDomain.update({
    where: { id: domainId },
    data: { status: broken ? "FAILED" : "PENDING", recordType: null, dnsError: detail, lastCheckedAt: now },
  });
  return {
    domain: row.domain,
    status: broken ? "FAILED" : "PENDING",
    method: null,
    message: detail,
  };
}

/** Serialize a SiteDomain row for the client. */
export function toSiteDomainItem(d: {
  id: string;
  siteId: string;
  domain: string;
  status: string;
  verificationToken: string;
  recordType: string | null;
  dnsError: string | null;
  lastCheckedAt: Date | null;
  createdAt: Date;
}): SiteDomainItem {
  return {
    id: d.id,
    siteId: d.siteId,
    domain: d.domain,
    status: d.status as SiteDomainStatus,
    verificationToken: d.verificationToken,
    recordType: (d.recordType as "CNAME" | "TXT" | null) ?? null,
    dnsError: d.dnsError,
    lastCheckedAt: d.lastCheckedAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
  };
}

/** Random verification token (readable, URL-safe, no look-alike characters). */
export function newVerificationToken(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 16; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
