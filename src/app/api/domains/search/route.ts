import { NextRequest, NextResponse } from "next/server";
import { TLDS, domainPrice, isPremiumDomain, sanitizeDomainQuery } from "@/lib/products";
import { checkDomainAvailability } from "@/lib/domain-availability";
import type { DomainResult } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const name = sanitizeDomainQuery(req.nextUrl.searchParams.get("q") ?? "");

  if (!name || name.length < 2 || name.length > 63) {
    return NextResponse.json({ error: "Enter a name between 2 and 63 characters" }, { status: 400 });
  }

  // Real availability: RDAP + DNS-over-HTTPS per TLD, all in parallel.
  const checks = await Promise.all(
    TLDS.map(async (t) => {
      const check = await checkDomainAvailability(name, t.tld);
      const available = check.status === "available";
      return {
        domain: `${name}${t.tld}`,
        tld: t.tld,
        available,
        status: check.status,
        checkedVia: check.via,
        price: domainPrice(name, t.tld),
        premium: available && isPremiumDomain(name),
      } satisfies DomainResult;
    })
  );

  const results = [...checks];
  // available first (unknown last), then by price
  results.sort(
    (a, b) =>
      (a.status === "unknown" ? 1 : 0) - (b.status === "unknown" ? 1 : 0) ||
      Number(b.available) - Number(a.available) ||
      a.price - b.price
  );

  return NextResponse.json({ name, checked: true, results });
}
