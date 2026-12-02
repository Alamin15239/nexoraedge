import {
  deleteSiteObjects,
  getNeonStorageConfig,
  getNeonObject,
  isSiteObjectKeyForSite,
  siteObjectKey,
  uploadSiteObjects,
} from "../src/lib/neon-storage";

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
const calls: Array<{ method: string; url: string; authorization: string | null }> = [];

try {
  delete process.env.NEON_STORAGE_ENDPOINT;
  delete process.env.NEON_STORAGE_REGION;
  delete process.env.NEON_STORAGE_BUCKET;
  delete process.env.NEON_STORAGE_ACCESS_KEY_ID;
  delete process.env.NEON_STORAGE_SECRET_ACCESS_KEY;
  if (getNeonStorageConfig() !== null) throw new Error("storage should remain optional until configured");

  process.env.NEON_STORAGE_ENDPOINT = "https://br-spring-fire-bchxqow9.storage.c-16.us-east-1.aws.neon.tech";
  process.env.NEON_STORAGE_REGION = "us-east-1";
  process.env.NEON_STORAGE_BUCKET = "nexoraedge-site-artifacts";
  process.env.NEON_STORAGE_ACCESS_KEY_ID = "nak_test_key";
  process.env.NEON_STORAGE_SECRET_ACCESS_KEY = "nsk_test_secret";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ method, url, authorization });
    if (method === "GET") return new Response(new TextEncoder().encode("served from Neon"), { status: 200 });
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  const config = getNeonStorageConfig();
  if (!config) throw new Error("configured storage settings were not loaded");
  const objectKey = siteObjectKey("site_1", "deploy_1", "assets/app.js");
  if (!isSiteObjectKeyForSite(objectKey, "site_1") || isSiteObjectKeyForSite("sites/site_2/deployments/deploy_1/index.html", "site_1") ||
      isSiteObjectKeyForSite("sites/site_1/deployments/deploy_1/../secret", "site_1")) {
    throw new Error("site object ownership and path validation failed");
  }
  const uploaded = await uploadSiteObjects(config, "site_1", "deploy_1", [
    { path: "index.html", data: new TextEncoder().encode("hello"), contentType: "text/html; charset=utf-8" },
    { path: "assets/app.js", data: new TextEncoder().encode("console.log(1)"), contentType: "text/javascript" },
  ]);
  if (uploaded.length !== 2 || uploaded.some((item) => !item.storageKey.startsWith("sites/site_1/deployments/deploy_1/"))) {
    throw new Error("site uploads did not produce deployment-scoped object keys");
  }
  const content = await getNeonObject(config, uploaded[0].storageKey);
  if (new TextDecoder().decode(content) !== "served from Neon") throw new Error("Neon object download failed");
  await deleteSiteObjects(config, uploaded.map((item) => item.storageKey));

  if (calls.filter((call) => call.method === "PUT").length !== 2 ||
      calls.filter((call) => call.method === "DELETE").length !== 2 ||
      calls.filter((call) => call.method === "GET").length !== 1) {
    throw new Error("expected signed PUT, GET and DELETE operations");
  }
  if (calls.some((call) => !call.url.includes("/nexoraedge-site-artifacts/sites/site_1/") ||
      !call.authorization?.startsWith("AWS4-HMAC-SHA256 "))) {
    throw new Error("Neon storage requests must be path-style and SigV4 signed");
  }
  console.log("NEON OBJECT STORAGE TESTS PASSED");
} finally {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(originalEnv)) process.env[key] = value;
}
