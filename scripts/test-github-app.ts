/* Validation harness for the GitHub App integration — manifest-flow edition
   (run with bun):
   1. appConfigured() — false until the app exists in the database
   2. buildManifest() — pre-filled manifest shape (permissions, redirect+uid)
   3. convertManifestCode() — exchanges the code, stores credentials in the database
   4. PKCS#1 PEM → PKCS#8 → RS256 App JWT (signed + verified with the public key)
   5. installation tokens (fetched once, then cached)
   6. install-state HMAC (valid / tampered)
   7. getUserToken resolution — installation wins, PAT fallback (real sqlite)
   8. listInstallationRepos mapping */
import { existsSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { appConfigured, appJwt, buildManifest, convertManifestCode, createInstallState, verifyInstallState, installationToken, listInstallationRepos, getAppConfig, installFormHtml, findAndRecordInstallationForUser } from "@/lib/github-app";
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

/* ---------- stubbed api.github.com (manifest conversion + tokens + repos) ---------- */
const realFetch = globalThis.fetch;
let conversionFetches = 0;
let installationTokenFetches = 0;
// PKCS#1 private key fixture — generated with node:crypto (GitHub's format).
const nodeCrypto = createRequire(import.meta.url)("node:crypto");
const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
});
const APP = { id: "987654", slug: "nexoraedge-test", pem: privateKey };

globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/app-manifests/") && url.includes("/conversions")) {
    conversionFetches++;
    const code = url.match(/app-manifests\/([^/]+)\/conversions/)?.[1] ?? "";
    if (code !== "good-code") {
      return new Response(JSON.stringify({ message: "Bad credential" }), { status: 401, headers: { "content-type": "application/json" } });
    }
    return new Response(
      JSON.stringify({
        id: Number(APP.id),
        slug: APP.slug,
        pem: APP.pem,
        client_id: "Iv1.test",
        client_secret: "secret-test",
        webhook_secret: "whsec-test",
      }),
      { status: 201, headers: { "content-type": "application/json" } }
    );
  }
  if (url.includes("/app/installations/42/access_tokens")) {
    installationTokenFetches++;
    return new Response(
      JSON.stringify({ token: "ghs_testtoken", expires_at: new Date(Date.now() + 3600_000).toISOString() }),
      { status: 201, headers: { "content-type": "application/json" } }
    );
  }
  if (url.includes("/app/installations?") || url === "https://api.github.com/app/installations") {
    return new Response(
      JSON.stringify([{ id: 777, account: { login: "Alamin15239" } }]),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  if (url.includes("/installation/repositories")) {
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

/* ---------- real sqlite database ---------- */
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

/* ---------- 1. config detection ---------- */
console.log("1. appConfigured()");
await check("false before the manifest flow creates the app", async () => {
  if (await appConfigured(db)) throw new Error("true with no config row");
});

/* ---------- 2. manifest ---------- */
console.log("2. buildManifest()");
await check("pre-fills name, permissions, callback + uid-bound redirect", () => {
  const manifest = buildManifest("user_abc", "https://nexoraedge.digital");
  const redirectUrl = manifest.redirect_url as string;
  const json = JSON.stringify(manifest);
  if (!String(manifest.name).startsWith("NexoraEdge-")) throw new Error("name");
  if (!redirectUrl.includes("/api/github/app/callback?uid=user_abc")) throw new Error(redirectUrl);
  if (!json.includes('"contents":"write"')) throw new Error("contents permission");
  if (!json.includes('"actions":"write"')) throw new Error("actions permission");
  if (!json.includes('"packages":"read"')) throw new Error("packages permission");
  const hook = manifest.hook_attributes as { active: boolean };
  if (hook.active !== false) throw new Error("webhook must be inactive");
});
await check("handoff form POSTs the manifest to GitHub with the CSRF state", () => {
  const manifest = buildManifest("user_abc", "https://nexoraedge.digital");
  const state = "csrf-state-token";
  const html = installFormHtml(manifest, state);
  if (!html.includes('action="https://github.com/settings/apps/new?state=csrf-state-token"')) throw new Error("action/state missing");
  if (!html.includes('name="manifest"')) throw new Error("manifest field missing");
  if (!html.includes("&quot;contents&quot;:&quot;write&quot;")) throw new Error("manifest JSON not embedded correctly");
  if (!html.includes('id="manifest-form"') || !html.includes(".submit()")) throw new Error("auto-submit missing");
});

/* ---------- 3. conversion ---------- */
console.log("3. convertManifestCode()");
await check("exchanges the code and stores credentials in the database", async () => {
  const { slug } = await convertManifestCode(db, "good-code", "user_abc");
  if (slug !== APP.slug) throw new Error(slug);
  const config = await getAppConfig(db);
  if (!config || config.appId !== APP.id) throw new Error("config not stored");
  if (config.createdBy !== "user_abc") throw new Error(`createdBy: ${config.createdBy}`);
  if (!config.pem.includes("BEGIN RSA PRIVATE KEY")) throw new Error("pem missing");
  if (!(await appConfigured(db))) throw new Error("appConfigured still false");
});
await check("bad/expired code is rejected with a clear error", async () => {
  try {
    await convertManifestCode(db, "bad-code");
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes("GitHub")) throw new Error(`wrong error: ${e}`);
    return;
  }
  throw new Error("bad code accepted");
});

/* ---------- 4. App JWT ---------- */
console.log("4. App JWT");
await check("RS256 JWT bound to the manifest-created app id", async () => {
  const config = await getAppConfig(db);
  const jwt = await appJwt(config!);
  const [h, p, s] = jwt.split(".");
  if (!h || !p || !s) throw new Error("not a 3-part JWT");
  const header = JSON.parse(atob(h.replace(/-/g, "+").replace(/_/g, "/")));
  const payload = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/")));
  if (header.alg !== "RS256") throw new Error(`alg: ${header.alg}`);
  if (payload.iss !== APP.id) throw new Error(`iss: ${payload.iss}`);
  const spkiDer = Buffer.from(publicKey.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64");
  const pubKey = await crypto.subtle.importKey("spki", spkiDer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    pubKey,
    Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    new TextEncoder().encode(`${h}.${p}`)
  );
  if (!ok) throw new Error("signature verify failed");
});

/* ---------- 5. installation tokens ---------- */
console.log("5. installationToken()");
await check("fetches once, then serves from cache", async () => {
  const t1 = await installationToken(db, "42");
  const t2 = await installationToken(db, "42");
  if (t1 !== "ghs_testtoken" || t2 !== t1) throw new Error("token mismatch");
  if (installationTokenFetches !== 1) throw new Error(`fetches: ${installationTokenFetches}`);
});

/* ---------- 6. install state ---------- */
console.log("6. install state");
await check("state round-trips to the userId", async () => {
  const state = await createInstallState("user_abc");
  if ((await verifyInstallState(state)) !== "user_abc") throw new Error("roundtrip failed");
});
await check("tampered or garbage state is rejected", async () => {
  const state = await createInstallState("user_abc");
  if ((await verifyInstallState(state + "x")) !== null) throw new Error("tampered accepted");
  if ((await verifyInstallState("garbage")) !== null) throw new Error("garbage accepted");
  if ((await verifyInstallState(null)) !== null) throw new Error("null accepted");
});

/* ---------- 7. getUserToken resolution ---------- */
console.log("7. getUserToken()");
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

/* ---------- 8. installation repo mapping ---------- */
console.log("8. listInstallationRepos()");
await check("maps GitHub repo JSON to the picker shape", async () => {
  const repos = await listInstallationRepos("ghs_testtoken");
  if (repos.length !== 1) throw new Error(`count: ${repos.length}`);
  const r = repos[0];
  if (r.fullName !== "Alamin15239/Fleet-Manager-System") throw new Error(r.fullName);
  if (!r.isPrivate || r.defaultBranch !== "main" || r.stars !== 3) throw new Error("fields wrong");
});

/* ---------- 9. auto-bind on status load ---------- */
console.log("9. findAndRecordInstallationForUser()");
await check("binds an installation whose account matches the connected GitHub login", async () => {
  const ok = await findAndRecordInstallationForUser(db, user.id);
  if (!ok) throw new Error("not bound");
  const row = await db.githubInstallation.findUnique({ where: { userId: user.id } });
  if (!row || row.installationId !== "777") throw new Error(`row: ${row?.installationId}`);
});
await check("no match → no binding, no error", async () => {
  await db.githubInstallation.deleteMany({ where: { userId: user.id } });
  await db.githubToken.update({ where: { userId: user.id }, data: { ghUser: "someone-else" } });
  const ok = await findAndRecordInstallationForUser(db, user.id);
  if (ok) throw new Error("bound with a non-matching account");
  const row = await db.githubInstallation.findUnique({ where: { userId: user.id } });
  if (row) throw new Error("row should not exist");
  await db.githubToken.update({ where: { userId: user.id }, data: { ghUser: "alamin15239" } });
});

await db.$disconnect();
for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
globalThis.fetch = realFetch;

if (failures > 0) {
  console.log(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log("\nALL GITHUB-APP CHECKS PASSED");
