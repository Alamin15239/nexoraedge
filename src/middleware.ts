/* Custom-domain routing: requests arriving with a foreign Host header (a
   domain added in the dashboard, pointed at NexoraEdge from another DNS
   provider) are rewritten to /s/by-host/<host>/... where a route handler maps
   the host to the owning site. Platform hosts pass through untouched. */

import { NextRequest, NextResponse } from "next/server";

const PLATFORM_HOSTS = new Set([
  "nexoraedge.digital",
  "www.nexoraedge.digital",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);
const PLATFORM_SUFFIXES = [".workers.dev", ".pages.dev", ".localhost"];

function isPlatformHost(hostHeader: string): boolean {
  const host = hostHeader.toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, "");
  if (!host) return true;
  if (PLATFORM_HOSTS.has(host)) return true;
  return PLATFORM_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export function middleware(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  if (!host || isPlatformHost(host)) return NextResponse.next();

  const url = new URL(req.url);
  const path = url.pathname === "/" ? "" : url.pathname;
  return NextResponse.rewrite(new URL(`/s/by-host/${encodeURIComponent(host)}${path}${url.search}`, req.url));
}

export const config = {
  // Everything except the platform API, Next internals, static assets and
  // /s/ (the subdomain serving space). Only foreign-host requests are
  // affected at runtime anyway — the platform-host guard returns early.
  matcher: ["/((?!api/|_next/|s/|favicon.ico|robots.txt|sitemap.xml).*)"],
};
