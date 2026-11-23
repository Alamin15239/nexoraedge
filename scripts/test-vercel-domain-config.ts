import { getVercelDomainDnsConfiguration } from "../src/lib/providers/vercel-domains";

const originalFetch = globalThis.fetch;
process.env.VERCEL_TOKEN = "test-token";
process.env.VERCEL_TEAM_ID = "team_test123";
let requestedUrl = "";
let requestedAuthorization = "";

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  requestedUrl = String(input);
  requestedAuthorization = new Headers(init?.headers).get("authorization") ?? "";
  return Response.json({
    misconfigured: true,
    recommendedIPv4: "76.76.21.21",
    recommendedCNAME: "cname.vercel-dns-0.com.",
    configuredBy: "CNAME",
  });
}) as typeof fetch;

const result = await getVercelDomainDnsConfiguration("WWW.Example.com.");
if (result.domain !== "www.example.com") throw new Error("hostname was not normalized");
if (!result.misconfigured || result.recommendedA !== "76.76.21.21") throw new Error("A record guidance missing");
if (result.recommendedCname !== "cname.vercel-dns-0.com") throw new Error("CNAME target was not normalized");
if (!requestedUrl.includes("/v6/domains/www.example.com/config")) throw new Error("wrong Vercel config endpoint");
if (!requestedUrl.includes("teamId=team_test123")) throw new Error("team scope missing");
if (requestedAuthorization !== "Bearer test-token") throw new Error("bearer authorization missing");

let rejected = false;
try { await getVercelDomainDnsConfiguration("not a domain"); } catch { rejected = true; }
if (!rejected) throw new Error("invalid hostname accepted");

globalThis.fetch = originalFetch;
delete process.env.VERCEL_TOKEN;
delete process.env.VERCEL_TEAM_ID;
console.log("VERCEL DOMAIN CONFIGURATION TESTS PASSED");
