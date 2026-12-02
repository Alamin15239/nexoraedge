import { serveSiteFiles, siteNotFound } from "../src/lib/site-serving";

const notFound = await siteNotFound('<img src=x onerror="alert(1)">').text();
if (notFound.includes('<img src=x')) throw new Error("site name was not HTML-escaped");
if (!notFound.includes("&lt;img")) throw new Error("escaped site name is missing");

let lookups = 0;
const fakeDb = {
  siteFile: {
    findUnique: async ({ where }: { where: { siteId_path: { path: string } } }) => {
      lookups += 1;
      if (where.siteId_path.path === "100%") {
        return { data: Buffer.from("safe").toString("base64"), contentType: "text/plain", storageKey: null };
      }
      return null;
    },
  },
} as any;

const traversal = await serveSiteFiles(fakeDb, "site_1", ["..", "private.txt"], "Customer Site");
if (traversal.status !== 404 || lookups !== 0) {
  throw new Error("path traversal was not rejected before file lookup");
}

const percentPath = await serveSiteFiles(fakeDb, "site_1", ["100%"], "Customer Site");
if (await percentPath.text() !== "safe") {
  throw new Error("literal percent filename was incorrectly decoded");
}
const savedFetch = globalThis.fetch;
const savedStorageEnv = {
  endpoint: process.env.NEON_STORAGE_ENDPOINT,
  region: process.env.NEON_STORAGE_REGION,
  bucket: process.env.NEON_STORAGE_BUCKET,
  access: process.env.NEON_STORAGE_ACCESS_KEY_ID,
  secret: process.env.NEON_STORAGE_SECRET_ACCESS_KEY,
};
try {
  process.env.NEON_STORAGE_ENDPOINT = "https://br-spring-fire-bchxqow9.storage.c-16.us-east-1.aws.neon.tech";
  process.env.NEON_STORAGE_REGION = "us-east-1";
  process.env.NEON_STORAGE_BUCKET = "nexoraedge-site-artifacts";
  process.env.NEON_STORAGE_ACCESS_KEY_ID = "nak_test";
  process.env.NEON_STORAGE_SECRET_ACCESS_KEY = "nsk_test";
  globalThis.fetch = (async () => new Response(new TextEncoder().encode("neon asset"), { status: 200 })) as typeof fetch;
  const neonDb = {
    siteFile: {
      findUnique: async () => ({
        data: "",
        contentType: "text/html; charset=utf-8",
        storageKey: "sites/site_1/deployments/deploy_1/index.html",
      }),
    },
  } as any;
  const neonResponse = await serveSiteFiles(neonDb, "site_1", [], "Customer Site");
  if (await neonResponse.text() !== "neon asset" || neonResponse.headers.get("x-served-by") !== "nexoraedge-neon-storage") {
    throw new Error("Neon-backed site asset was not served through private object retrieval");
  }
} finally {
  globalThis.fetch = savedFetch;
  const entries = [
    ["NEON_STORAGE_ENDPOINT", savedStorageEnv.endpoint],
    ["NEON_STORAGE_REGION", savedStorageEnv.region],
    ["NEON_STORAGE_BUCKET", savedStorageEnv.bucket],
    ["NEON_STORAGE_ACCESS_KEY_ID", savedStorageEnv.access],
    ["NEON_STORAGE_SECRET_ACCESS_KEY", savedStorageEnv.secret],
  ] as const;
  for (const [key, value] of entries) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
console.log("STATIC SITE SERVING SECURITY TESTS PASSED");
