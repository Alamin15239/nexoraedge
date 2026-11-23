/* Custom domains for a site: list + add.
   Adding a domain creates a PENDING row with a verification token and kicks
   an immediate DNS check via waitUntil; the list endpoint re-checks stale
   PENDING domains automatically so propagation is picked up hands-free. */

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { getHostingProvider } from "@/lib/providers/registry";
import { getVercelDomainDnsConfiguration } from "@/lib/providers/vercel-domains";
import { getVercelProjectDomain } from "@/lib/providers/vercel";
import {
  CNAME_TARGET,
  isValidDomain,
  newVerificationToken,
  normalizeDomain,
  reservedDomainProblem,
  toSiteDomainItem,
  txtRecordName,
  txtRecordValue,
  verifySiteDomain,
} from "@/lib/domains";

export const dynamic = "force-dynamic";

function vercelDnsRecords(domain: string, config: Awaited<ReturnType<typeof getVercelDomainDnsConfiguration>>, verification: Array<{ type: string; domain: string; value: string }> = []) {
  const name = domain.split(".").length === 2 ? "@" : domain;
  const records: Array<{ type: "A" | "CNAME" | "TXT"; name: string; value: string }> = [];
  if (config.recommendedA) records.push({ type: "A", name, value: config.recommendedA });
  if (config.recommendedCname) records.push({ type: "CNAME", name, value: config.recommendedCname });
  for (const challenge of verification) {
    if (challenge.type !== "TXT" && challenge.type !== "CNAME") continue;
    if (!records.some((record) => record.type === challenge.type && record.name === challenge.domain && record.value === challenge.value)) {
      records.push({ type: challenge.type, name: challenge.domain, value: challenge.value });
    }
  }
  return records;
}



/** Re-check stale PENDING domains detached (the client "Check now" button also covers it). */
function kickVerification(domains: Array<{ id: string; status: string; lastCheckedAt: Date | null }>) {
  for (const d of domains) {
    const stale = !d.lastCheckedAt || Date.now() - d.lastCheckedAt.getTime() > 45_000;
    if (d.status === "PENDING" && stale) {
      void verifySiteDomain(getDb(), d.id).catch(() => undefined);
    }
  }
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({
    where: { id, userId: sessionUser.id },
    select: { id: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  const domains = await db.siteDomain.findMany({
    where: { siteId: id },
    orderBy: { createdAt: "desc" },
  });

  kickVerification(domains);
  const items = await Promise.all(domains.map(async (domainRow) => {
    const item = toSiteDomainItem(domainRow);
    if (site.hostingProvider !== "vercel") return { ...item, dnsProvider: "nexora" as const };
    if (domainRow.status !== "PENDING" && domainRow.status !== "FAILED") {
      return { ...item, dnsProvider: "vercel" as const };
    }
    if (!site.providerProjectId) return { ...item, dnsProvider: "vercel" as const, dnsRecords: [] };
    try {
      const [config, projectDomain] = await Promise.all([
        getVercelDomainDnsConfiguration(domainRow.domain),
        getVercelProjectDomain(site.providerProjectId, domainRow.domain),
      ]);
      return { ...item, dnsProvider: "vercel" as const, dnsRecords: vercelDnsRecords(domainRow.domain, config, projectDomain.verification) };
    } catch {
      return { ...item, dnsProvider: "vercel" as const, dnsRecords: [] };
    }
  }));
  const providerManaged = site.hostingProvider === "vercel";
  return NextResponse.json({
    domains: items,
    cnameTarget: providerManaged ? null : CNAME_TARGET,
    txtName: !providerManaged && domains.length ? txtRecordName(domains[0].domain) : null,
    txtValue: !providerManaged && domains.length ? txtRecordValue(domains[0].verificationToken) : null,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({
    where: { id, userId: sessionUser.id },
    select: { id: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  let body: { domain?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const domain = normalizeDomain(body.domain ?? "");
  if (!domain) {
    return NextResponse.json({ error: "Enter a domain, e.g. www.myapp.com or myapp.com" }, { status: 400 });
  }
  if (!isValidDomain(domain)) {
    return NextResponse.json(
      { error: `"${domain}" is not a valid hostname — enter a domain you own, like myapp.com` },
      { status: 400 }
    );
  }
  const reserved = reservedDomainProblem(domain);
  if (reserved) return NextResponse.json({ error: reserved }, { status: 400 });

  const takenByAnyone = await db.siteDomain.findUnique({ where: { domain }, select: { id: true, siteId: true } });
  if (takenByAnyone) {
    return NextResponse.json(
      { error: takenByAnyone.siteId === id ? "This domain is already added to this site" : "This domain is already connected on NexoraEdge" },
      { status: 409 }
    );
  }

  const count = await db.siteDomain.count({ where: { siteId: id } });
  if (count >= 10) {
    return NextResponse.json({ error: "Domain limit reached (10 per site)" }, { status: 400 });
  }

  let dnsRecords: Array<{ type: "A" | "CNAME" | "TXT"; name: string; value: string }> = [];
  if (site.hostingProvider === "vercel") {
    if (!site.providerProjectId) {
      return NextResponse.json({ error: "This site's Vercel project has not been provisioned." }, { status: 409 });
    }
    let provider: ReturnType<typeof getHostingProvider>;
    try {
      provider = getHostingProvider("vercel");
    } catch {
      return NextResponse.json({ error: "Vercel customer hosting is not enabled for this site." }, { status: 403 });
    }
    try {
      const attached = await provider.listDomains(site.providerProjectId);
      const existing = attached.find((item) => item.name.toLowerCase() === domain);
      const projectDomain = existing
        ? await getVercelProjectDomain(site.providerProjectId, domain)
        : await provider.addDomain(site.providerProjectId, domain);
      const config = await getVercelDomainDnsConfiguration(domain);
      dnsRecords = vercelDnsRecords(domain, config, projectDomain.verification);
    } catch {
      return NextResponse.json({ error: "Could not attach this domain to the hosting provider or retrieve its DNS instructions." }, { status: 502 });
    }
  }

  const created = await db.siteDomain.create({
    data: {
      siteId: id,
      userId: sessionUser.id,
      domain,
      status: "PENDING",
      verificationToken: newVerificationToken(),
    },
  });

  // Check DNS right away — provider domains use provider verification, not Nexora's CNAME/TXT challenge.
  await verifySiteDomain(db, created.id).catch(() => undefined);
  const updated = await db.siteDomain.findUnique({ where: { id: created.id } });
  const item = toSiteDomainItem(updated ?? created);
  return NextResponse.json({
    domain: site.hostingProvider === "vercel"
      ? { ...item, dnsProvider: "vercel" as const, dnsRecords }
      : { ...item, dnsProvider: "nexora" as const },
  }, { status: 201 });
}
