/* Custom domains for a site: list + add.
   Adding a domain creates a PENDING row with a verification token and kicks
   an immediate DNS check via waitUntil; the list endpoint re-checks stale
   PENDING domains automatically so propagation is picked up hands-free. */

import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { ensureSitesSchema } from "@/lib/sites-schema";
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

/** Re-check stale PENDING domains in the background (no await). */
function kickVerification(domains: Array<{ id: string; status: string; lastCheckedAt: Date | null }>) {
  try {
    const { ctx } = getCloudflareContext();
    for (const d of domains) {
      const stale = !d.lastCheckedAt || Date.now() - d.lastCheckedAt.getTime() > 45_000;
      if (d.status === "PENDING" && stale) {
        ctx.waitUntil(verifySiteDomain(getDb(), d.id));
      }
    }
  } catch {
    // no Cloudflare context (local dev) — the client "Check now" button covers it
  }
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true } });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });

  const domains = await db.siteDomain.findMany({
    where: { siteId: id },
    orderBy: { createdAt: "desc" },
  });

  kickVerification(domains);
  return NextResponse.json({
    domains: domains.map(toSiteDomainItem),
    cnameTarget: CNAME_TARGET,
    txtName: domains.length ? txtRecordName(domains[0].domain) : null,
    txtValue: domains.length ? txtRecordValue(domains[0].verificationToken) : null,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);

  const site = await db.site.findFirst({ where: { id, userId: sessionUser.id }, select: { id: true } });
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

  const created = await db.siteDomain.create({
    data: {
      siteId: id,
      userId: sessionUser.id,
      domain,
      status: "PENDING",
      verificationToken: newVerificationToken(),
    },
  });

  // Check DNS right away — most providers are already configured by now.
  try {
    const { ctx } = getCloudflareContext();
    ctx.waitUntil(verifySiteDomain(db, created.id));
  } catch {
    void verifySiteDomain(db, created.id).catch(() => undefined);
  }

  return NextResponse.json({ domain: toSiteDomainItem(created) }, { status: 201 });
}
