import { serveProviderSite } from "../src/lib/site-serving";

let upstreamUrl = "";
let upstreamCalls = 0;
const fakeDb = {
  deployment: {
    findFirst: async () => ({
      providerDeploymentUrl: "https://nexora-test-abc123.vercel.app",
    }),
  },
} as any;

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    upstreamCalls += 1;
    upstreamUrl = String(input);
    return new Response("<h1>Provider site</h1>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }) as typeof fetch;

  const response = await serveProviderSite(
    fakeDb,
    "site_1",
    ["assets", "logo image.svg"],
    "https://demo.nexoraedge.digital/assets/logo%20image.svg?v=2",
    "Demo"
  );
  if (response.status !== 200) throw new Error("provider proxy did not return upstream success");
  if (await response.text() !== "<h1>Provider site</h1>") throw new Error("provider response body was not proxied");
  const parsed = new URL(upstreamUrl);
  if (parsed.hostname !== "nexora-test-abc123.vercel.app") throw new Error("proxy changed provider hostname");
  if (parsed.pathname !== "/assets/logo%20image.svg" || parsed.search !== "?v=2") {
    throw new Error(`proxy did not safely preserve path/query: ${parsed}`);
  }
  if (response.headers.get("x-served-by") !== "nexoraedge-provider-proxy") {
    throw new Error("provider proxy marker missing");
  }

  upstreamCalls = 0;
  const traversal = await serveProviderSite(fakeDb, "site_1", ["..", "secret"], "https://demo.nexoraedge.digital/");
  if (traversal.status !== 404 || upstreamCalls !== 0) throw new Error("provider proxy did not reject traversal");
  const backslash = await serveProviderSite(fakeDb, "site_1", ["assets\\\\..\\\\secret.txt"], "https://demo.nexoraedge.digital/");
  if (backslash.status !== 404 || upstreamCalls !== 0) throw new Error("provider proxy did not reject backslash traversal");

  const invalidDb = {
    deployment: {
      findFirst: async () => ({ providerDeploymentUrl: "https://169.254.169.254/latest/meta-data" }),
    },
  } as any;
  const invalid = await serveProviderSite(invalidDb, "site_1", [], "https://demo.nexoraedge.digital/");
  if (invalid.status !== 502 || upstreamCalls !== 0) throw new Error("provider proxy accepted a non-Vercel upstream");
} finally {
  globalThis.fetch = originalFetch;
}

console.log("PROVIDER SITE SERVING SECURITY TESTS PASSED");
