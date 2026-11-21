/* Validation harness for the GitHub App integration (run with bun):
   1. appConfigured() detection
   2. PKCS#1 PEM → PKCS#8 → RS256 App JWT (signed + verified with the public key)
   3. installation tokens (fetched once, then cached)
   4. install-state HMAC (valid / tampered)
   5. getUserToken resolution — installation wins, PAT fallback (real sqlite)
   6. listInstallationRepos mapping */
import { existsSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { AwsClient } from "aws4fetch"; // presence check only — proves deps intact
import { appConfigured, appJwt, createInstallState, verifyInstallState, installationToken, listInstallationRepos } from "@/lib/github-app";
import { getUserToken } from "@/lib/github";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { PrismaClient } from "@prisma/client";

let failures = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok    ${name}`))
    .catch((e) => {
      failures++;
      console.log(`  FAIL  ${name}: ${e instanceof Error ? e.message : e}`);
    });
}

/* ---------- 1. config detection ---------- */
console.log("1. appConfigured()");
await check("reports false before secrets are set", () => {
  if (appConfigured()) throw new Error("appConfigured true with no secrets");
});

/* ---------- stubbed api.github.com ---------- */
const realFetch = globalThis.fetch;
let installationTokenFetches = 0;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("api.github.com/app/installations/42/access_tokens")) {
    installationTokenFetches++;
    return new Response(
      JSON.stringify({ token: "ghs_testtoken", expires_at: new Date(Date.now() + 3600_000).toISOString() }),
      { status: 201, headers: { "content-type": "application/json" } }
    );
  }
  if (url.includes("api.github.com/installation/repositories")) {
    return new Response(
      JSON.stringify({
        repositories: [
          {
            name: "Fleet-Manager-System",
            full_name: "Alamin15239/Fleet-Manager-System",
            private: true,
            description: "fleet",
            language: "TypeScript",
            stargazers_count: 3,
            fork: false,
            default_branch: "main",
            pushed_at: "2026-11-21T00:00:00Z",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

/* ---------- 2. key handling + App JWT ---------- */
console.log("2. PKCS#1 → PKCS#8 → App JWT");
const nodeCrypto = createRequire(import.meta.url)("node:crypto");
const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" }, // GitHub's format
});
process.env.GITHUB_APP_ID = "123456";
process.env.GITHUB_APP_SLUG = "nexoraedge";
process.env.GITHUB_APP_PRIVATE_KEY = privateKey;

await check("appConfigured true after secrets", () => {
  if (!appConfigured()) throw new Error("still false");
});
await check("appJwt is a valid RS256 JWT bound to the app id", async () => {
  const jwt = await appJwt();
  const [h, p, s] = jwt.split(".");
  if (!h || !p || !s) throw new Error("not a 3-part JWT");
  const header = JSON.parse(atob(h.replace(/-/g, "+").replace(/_/g, "/")));
  const payload = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/")));
  if (header.alg !== "RS256") throw new Error(`alg: ${header.alg}`);
  if (payload.iss !== "123456") throw new Error(`iss: ${payload.iss}`);
  if (payload.exp <= payload.iat) throw new Error("exp/iat wrong");
  const spkiDer = Buffer.from(
    publicKey.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
    "base64"
  );
  const pubKey = await crypto.subtle.importKey("spki", spkiDer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    pubKey,
    Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    new TextEncoder().encode(`${h}.${p}`)
  );
  if (!ok) throw new Error("signature verify failed");
});

/* ---------- 3. installation tokens ---------- */
console.log("3. installationToken()");
await check("fetches once, then serves from cache", async () => {
  const t1 = await installationToken("42");
  const t2 = await installationToken("42");
  if (t1 !== "ghs_testtoken" || t2 !== t1) throw new Error("token mismatch");
  if (installationTokenFetches !== 1) throw new Error(`fetches: ${installationTokenFetches}`);
});

/* ---------- 4. install state ---------- */
console.log("4. install state");
await check("state round-trips to the userId", async () => {
  const state = await createInstallState("user_abc");
  const userId = await verifyInstallState(state);
  if (userId !== "user_abc") throw new Error(`got ${userId}`);
});
await check("tampered or garbage state is rejected", async () => {
  const state = await createInstallState("user_abc");
  if ((await verifyInstallState(state + "x")) !== null) throw new Error("tampered accepted");
  if ((await verifyInstallState("garbage")) !== null) throw new Error("garbage accepted");
  if ((await verifyInstallState(null)) !== null) throw new Error("null accepted");
});

/* ---------- 5. getUserToken resolution (real sqlite) ---------- */
console.log("5. getUserToken()");
const dbPath = "db/github-app-test.db";
for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
const req = createRequire(import.meta.url);
const { PrismaBetterSQLite3 } = req("@prisma/adapter-better-sqlite3");
const db = new PrismaClient({ adapter: new PrismaBetterSQLite3({ url: `file:${dbPath}` }) }) as unknown as PrismaClient;

await db.$executeRawUnsafe(
  `CREATE TABLE IF NOT EXISTS "User" (
     "id" TEXT NOT NULL PRIMARY KEY, "email" TEXT NOT NULL, "name" TEXT NOT NULL, "password" TEXT NOT NULL,
     "role" TEXT NOT NULL DEFAULT 'CUSTOMER', "emailVerifiedAt" DATETIME, "sessionVersion" INTEGER NOT NULL DEFAULT 0,
     "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL)`
);
await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`);
await ensureSitesSchema(db);

const user = await db.user.create({ data: { email: `ghapp-test-${Date.now()}@example.com`, name: "G", password: "x" } });
await db.githubToken.create({ data: { userId: user.id, token: "ghp_patfallback", ghUser: "alamin15239" } });

await check("installation token wins over the PAT", async () => {
  await db.githubInstallation.create({ data: { userId: user.id, installationId: "42", accountLogin: "alamin15239" } });
  const token = await getUserToken(db, user.id);
  if (token !== "ghs_testtoken") throw new Error(`got ${token}`);
});
await check("PAT is the fallback when no installation exists", async () => {
  await db.githubInstallation.deleteMany({ where: { userId: user.id } });
  const token = await getUserToken(db, user.id);
  if (token !== "ghp_patfallback") throw new Error(`got ${token}`);
});

/* ---------- 6. installation repo mapping ---------- */
console.log("6. listInstallationRepos()");
await check("maps GitHub repo JSON to the picker shape", async () => {
  const repos = await listInstallationRepos("ghs_testtoken");
  if (repos.length !== 1) throw new Error(`count: ${repos.length}`);
  const r = repos[0];
  if (r.fullName !== "Alamin15239/Fleet-Manager-System") throw new Error(r.fullName);
  if (!r.isPrivate || r.defaultBranch !== "main" || r.stars !== 3) throw new Error("fields wrong");
});

await db.$disconnect();
for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
globalThis.fetch = realFetch;

if (failures > 0) {
  console.log(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log("\nALL GITHUB-APP CHECKS PASSED");
void AwsClient;
