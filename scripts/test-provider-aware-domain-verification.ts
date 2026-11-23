import { verifySiteDomain } from "../src/lib/domains";

const oldToken = process.env.VERCEL_TOKEN;
const oldTeam = process.env.VERCEL_TEAM_ID;
const originalFetch = globalThis.fetch;
process.env.VERCEL_TOKEN = "test-token";
process.env.VERCEL_TEAM_ID = "team_test";

function fakeDb(status = "PENDING") {
  const updates: any[] = [];
  return {
    updates,
    db: {
      siteDomain: {
        findUnique: async () => ({
          id: "domain_1",
          domain: "fleet.example.com",
          verificationToken: "unused",
          status,
          site: { hostingProvider: "vercel", providerProjectId: "prj_test123" },
        }),
        update: async (args: any) => { updates.push(args.data); return args.data; },
      },
    } as any,
  };
}

try {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/v9/projects/prj_test123/domains") {
      return Response.json({ domains: [{ name: "fleet.example.com", verified: true }] });
    }
    if (url.pathname === "/v6/domains/fleet.example.com/config") {
      return Response.json({ misconfigured: false, recommendedCNAME: "cname.vercel-dns.com" });
    }
    throw new Error("Unexpected Vercel API request: " + url.pathname);
  }) as typeof fetch;

  const ready = fakeDb();
  const verified = await verifySiteDomain(ready.db, "domain_1");
  if (verified?.status !== "VERIFIED" || ready.updates[0]?.recordType !== null || ready.updates[0]?.dnsError !== null) {
    throw new Error("Vercel-ready domain was not marked verified");
  }

  let verificationRequested = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/v9/projects/prj_test123/domains") {
      return Response.json({ domains: [{ name: "fleet.example.com", verified: verificationRequested }] });
    }
    if (url.pathname === "/v9/projects/prj_test123/domains/fleet.example.com/verify" && init?.method === "POST") {
      verificationRequested = true;
      return Response.json({ verified: true });
    }
    if (url.pathname === "/v6/domains/fleet.example.com/config") {
      return Response.json({ misconfigured: false });
    }
    throw new Error("Unexpected Vercel API request: " + url.pathname);
  }) as typeof fetch;
  const challenge = fakeDb();
  const challenged = await verifySiteDomain(challenge.db, "domain_1");
  if (challenged?.status !== "VERIFIED" || !verificationRequested) {
    throw new Error("Configured Vercel DNS did not trigger ownership verification");
  }

  const activeReady = fakeDb("ACTIVE");
  const activeVerified = await verifySiteDomain(activeReady.db, "domain_1");
  if (activeVerified?.status !== "ACTIVE" || activeReady.updates[0]?.status !== "ACTIVE") {
    throw new Error("Successful verification downgraded an active domain to verified");
  }

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/v9/projects/prj_test123/domains") {
      return Response.json({ domains: [{ name: "fleet.example.com", verified: true }] });
    }
    if (url.pathname === "/v6/domains/fleet.example.com/config") {
      return Response.json({ misconfigured: true });
    }
    throw new Error("Unexpected Vercel API request: " + url.pathname);
  }) as typeof fetch;

  const broken = fakeDb("ACTIVE");
  const failed = await verifySiteDomain(broken.db, "domain_1");
  if (failed?.status !== "FAILED" || !String(broken.updates[0]?.dnsError).includes("DNS is misconfigured")) {
    throw new Error("Misconfigured Vercel DNS was not marked failed");
  }

  globalThis.fetch = (async () => new Response("unavailable", { status: 503 })) as typeof fetch;
  const unavailable = fakeDb("ACTIVE");
  const transient = await verifySiteDomain(unavailable.db, "domain_1");
  if (transient?.status !== "ACTIVE" || !String(unavailable.updates[0]?.dnsError).includes("temporarily unavailable")) {
    throw new Error("Transient Vercel API failure changed the domain state");
  }

  console.log("PROVIDER-AWARE DOMAIN VERIFICATION TESTS PASSED");
} finally {
  globalThis.fetch = originalFetch;
  if (oldToken === undefined) delete process.env.VERCEL_TOKEN;
  else process.env.VERCEL_TOKEN = oldToken;
  if (oldTeam === undefined) delete process.env.VERCEL_TEAM_ID;
  else process.env.VERCEL_TEAM_ID = oldTeam;
}
