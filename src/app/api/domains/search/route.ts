import { NextRequest, NextResponse } from "next/server";
import { TLDS, domainPrice, isDomainAvailable, isPremiumDomain, sanitizeDomainQuery } from "@/lib/products";
import type { DomainResult } from "@/lib/types";

export async function GET(req: NextRequest) {
  const name = sanitizeDomainQuery(req.nextUrl.searchParams.get("q") ?? "");

  if (!name || name.length < 2 || name.length > 63) {
    return NextResponse.json({ error: "Enter a name between 2 and 63 characters" }, { status: 400 });
  }

  const results: DomainResult[] = TLDS.map((t) => {
    const available = isDomainAvailable(name, t.tld);
    return {
      domain: `${name}${t.tld}`,
      tld: t.tld,
      available,
      price: domainPrice(name, t.tld),
      premium: available && isPremiumDomain(name),
    };
  });

  // available first, then by price
  results.sort((a, b) => Number(b.available) - Number(a.available) || a.price - b.price);

  return NextResponse.json({ name, results });
}
