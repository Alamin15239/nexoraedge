/* Validation harness for the OCI build feature (run with bun):
   1. ociWorkflowYaml() — structural checks + python YAML parse when available
   2. imageFor() slug rules
   3. verifyGitHubOidc() — real RS256 verification against a locally minted
      GitHub-shaped token (JWKS endpoint is stubbed; every security claim is
      exercised: audience, repository, commit, workflow, expiry, alg, sig)
   4. advanceOciBuild() watchdog — timeout + progress + no-marker no-op,
      against a real local sqlite database via ensureSitesSchema() */
import { writeFileSync, unlinkSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { ociWorkflowYaml, imageFor, advanceOciBuild, OCI_AUDIENCE } from "@/lib/oci-build";
import { verifyGitHubOidc, OidcError } from "@/lib/oidc";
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
function rejectsOidc(name: string, tokenPromise: Promise<string>, expected: Parameters<typeof verifyGitHubOidc>[1]) {
  return check(name, async () => {
    try {
      await verifyGitHubOidc(`Bearer ${await tokenPromise}`, expected);
    } catch (e) {
      if (!(e instanceof OidcError)) throw new Error(`wrong error type: ${e}`);
      return;
    }
    throw new Error("expected OidcError, got success");
  });
}

/* ---------- 1. workflow template ---------- */
console.log("1. ociWorkflowYaml()");
const yaml = ociWorkflowYaml();
// forward slashes so the path is safe to embed in python/shell invocations
const YAML_PATH = `${tmpdir().replace(/\\/g, "/")}/nexora-oci-build.yml`;
writeFileSync(YAML_PATH, yaml);

await check("structural: inputs/steps/callback are present", () => {
  const required = [
    "name: NexoraEdge OCI Build",
    "id-token: write",
    "packages: write",
    "ref: ${{ inputs.commit_sha }}",
    "node .github/nexora-env.cjs",
    "docker/build-push-action@v6",
    "build-args: ${{ steps.bargs.outputs.args }}",
    "Prepare Docker build args",
    "NEXORA_NO_BUILD_ARGS=1",
    "provenance: false",
    "ghcr.io/${{ github.repository_owner }}/${{ inputs.image_name }}",
    // GHCR paths must be lowercase — the workflow normalizes the owner segment
    'IMAGE_NAME="${IMAGE_NAME,,}"',
    'echo "IMAGE_NAME=$IMAGE_NAME" >> "$GITHUB_ENV"',
    "/api/v1/github/deployments/$DEPLOYMENT_ID/oci-build-result",
    '&audience=${OIDC_AUDIENCE}',
    "{imageRef:$ref,imageDigest:$digest}",
    "docker buildx imagetools inspect",
  ];
  for (const needle of required) if (!yaml.includes(needle)) throw new Error(`missing: ${needle}`);
});
await check("structural: python yaml.safe_load parses the template", () => {
  for (const py of ["python3", "python", "py -3"]) {
    try {
      execSync(`${py} -c "import yaml; yaml.safe_load(open(r'''${YAML_PATH}''')); print('YAML OK')"`, {
        stdio: "pipe",
      });
      return;
    } catch (e) {
      const msg = String((e as { stderr?: Buffer }).stderr ?? e);
      if (!/not (recognized|found)|Cannot find|No such file|command not found/i.test(msg)) throw e;
    }
  }
  console.log("        (python/yaml unavailable — structural checks only)");
});

/* ---------- 2. image name slug ---------- */
console.log("2. imageFor()");
await check("owner/repo are lowercased and joined", () => {
  if (imageFor("Alamin15239", "Fleet-Manager-System") !== "alamin15239-fleet-manager-system") {
    throw new Error(imageFor("Alamin15239", "Fleet-Manager-System"));
  }
});
await check("illegal characters become dashes, edges trimmed", () => {
  if (imageFor("Weird_Owner!", "my.app") !== "weird_owner--my.app") throw new Error(imageFor("Weird_Owner!", "my.app"));
});
await check("degenerate input falls back to 'app'", () => {
  if (imageFor("!!!", "###") !== "app") throw new Error(imageFor("!!!", "###"));
});

/* ---------- 3. OIDC verification ---------- */
console.log("3. verifyGitHubOidc()");
const COMMIT = "a".repeat(39) + "b";
const expected = {
  audience: OCI_AUDIENCE,
  repository: "Alamin15239/Fleet-Manager-System",
  commitSha: COMMIT,
  workflow: "nexora-oci-build.yml",
};

// Stub the JWKS endpoint (and api.github.com for the watchdog mirror) before
// any verification happens.
const realFetch = globalThis.fetch;
let jwksFetches = 0;
// Watchdog stub state — section 4/5 tests set these per check.
let ghRunStatus = "in_progress";
let ghRunConclusion: string | null = null;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === "https://token.actions.githubusercontent.com/.well-known/jwks") {
    jwksFetches++;
    return new Response(JSON.stringify({ keys: [{ ...TEST_JWK, kid: "test-kid", use: "sig", alg: "RS256" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (url.includes("api.github.com") && url.includes("/actions/runs")) {
    if (url.includes("/jobs")) {
      return new Response(
        JSON.stringify({
          jobs: [
            {
              name: "build",
              status: ghRunStatus === "completed" ? "completed" : "in_progress",
              conclusion: ghRunConclusion,
              steps: [
                { name: "Check out the exact commit", conclusion: "success" },
                { name: "Build and push the image", conclusion: ghRunConclusion === "failure" ? "failure" : null },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        workflow_runs: [
          {
            id: 99,
            name: "NexoraEdge OCI Build",
            status: ghRunStatus,
            conclusion: ghRunConclusion,
            html_url: "https://github.com/Alamin15239/Fleet-Manager-System/actions/runs/99",
            run_number: 7,
            created_at: new Date(Date.now() - 90_000).toISOString(),
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

const keyPair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"]
);
const TEST_JWK = await crypto.subtle.exportKey("jwk", keyPair.publicKey);

const b64url = (data: ArrayBuffer | Uint8Array): string => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const enc = new TextEncoder();
const mint = async (payload: Record<string, unknown>, opts: { alg?: string; tamper?: boolean } = {}): Promise<string> => {
  const header = { alg: opts.alg ?? "RS256", kid: "test-kid", typ: "JWT" };
  const h = b64url(enc.encode(JSON.stringify(header)));
  const p = b64url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, enc.encode(`${h}.${p}`)));
  if (opts.tamper) sig[sig.length - 1] ^= 0xff;
  return `${h}.${p}.${b64url(sig)}`;
};
const nowS = Math.floor(Date.now() / 1000);
const baseClaims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: OCI_AUDIENCE,
  repository: "alamin15239/fleet-manager-system",
  repository_owner: "alamin15239",
  sha: COMMIT,
  ref: "refs/heads/main",
  run_id: "12345",
  run_number: "7",
  run_attempt: "1",
  job_workflow_ref: "alamin15239/fleet-manager-system/.github/workflows/nexora-oci-build.yml@refs/heads/main",
  sub: "repo:alamin15239/fleet-manager-system:workflow_dispatch",
  exp: nowS + 300,
};

const good = await mint(baseClaims);
await check("accepts a well-formed callback token", async () => {
  const claims = await verifyGitHubOidc(`Bearer ${good}`, expected);
  if (claims.run_id !== "12345" || claims.run_number !== "7") throw new Error("claims not returned");
});
await rejectsOidc("rejects a missing/blank auth header", Promise.resolve(""), expected);
await rejectsOidc("rejects a foreign audience", mint({ ...baseClaims, aud: "someone-elses-audience" }), expected);
await rejectsOidc("rejects a foreign repository", mint({ ...baseClaims, repository: "evil/repo" }), expected);
await rejectsOidc("rejects a different commit", mint({ ...baseClaims, sha: "c".repeat(40) }), expected);
await rejectsOidc(
  "rejects a different workflow file",
  mint({ ...baseClaims, job_workflow_ref: "alamin15239/fleet-manager-system/.github/workflows/other.yml@refs/heads/main" }),
  expected
);
await rejectsOidc("rejects an expired token", mint({ ...baseClaims, exp: nowS - 600 }), expected);
await rejectsOidc("rejects algorithm confusion (HS256)", mint({ ...baseClaims }, { alg: "HS256" }), expected);
await rejectsOidc("rejects a tampered signature", mint({ ...baseClaims }, { tamper: true }), expected);
await check("no bearer prefix is rejected", async () => {
  try {
    await verifyGitHubOidc(good, expected);
  } catch (e) {
    if (!(e instanceof OidcError)) throw e;
    return;
  }
  throw new Error("raw token without Bearer prefix must fail");
});

/* ---------- 4. watchdog against a real local database ---------- */
console.log("4. advanceOciBuild() watchdog");

const req = createRequire(import.meta.url);
let PrismaBetterSQLite3: unknown;
try {
  PrismaBetterSQLite3 = req("@prisma/adapter-better-sqlite3").PrismaBetterSQLite3;
} catch {
  PrismaBetterSQLite3 = null;
}

if (!PrismaBetterSQLite3) {
  console.log("  skip  local sqlite adapter unavailable (better-sqlite3 needs a native build toolchain)");
} else {
  const dbPath = "db/oci-test.db";
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);

  const db = new PrismaClient({
    adapter: new (PrismaBetterSQLite3 as new (opts: { url: string }) => never)({ url: `file:${dbPath}` }),
  }) as unknown as PrismaClient;

  // ensureSitesSchema covers the sites feature tables only — add the minimal
  // User table the Site/Deployment foreign keys point at.
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS "User" (
       "id" TEXT NOT NULL PRIMARY KEY,
       "email" TEXT NOT NULL,
       "name" TEXT NOT NULL,
       "password" TEXT NOT NULL,
       "role" TEXT NOT NULL DEFAULT 'CUSTOMER',
       "emailVerifiedAt" DATETIME,
       "sessionVersion" INTEGER NOT NULL DEFAULT 0,
       "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
       "updatedAt" DATETIME NOT NULL
     )`
  );
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`);
  await ensureSitesSchema(db);

const user = await db.user.create({
  data: { email: `oci-test-${Date.now()}@example.com`, name: "OCI Test", password: "x" },
});
const site = await db.site.create({
  data: { userId: user.id, subdomain: `oci-test-${Date.now()}`, name: "t", repoUrl: "x", branch: "main", status: "BUILDING" },
});
const mkDeployment = async () =>
  db.deployment.create({
    data: {
      userId: user.id, siteId: site.id, owner: "Alamin15239", repo: "Fleet-Manager-System", repoUrl: "x", branch: "main",
      status: "BUILDING", commitSha: COMMIT, commitMessage: "test",
    },
  });
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

await check("times out when the marker is older than 30 minutes", async () => {
  const dep = await mkDeployment();
  await db.deploymentLog.create({
    data: { deploymentId: dep.id, level: "step", message: `[oci] dispatched at 2026-01-01T00:00:00Z on commit ${COMMIT.slice(0, 7)}`, createdAt: minutesAgo(31) },
  });
  await advanceOciBuild(db, dep.id, null);
  const after = await db.deployment.findUniqueOrThrow({ where: { id: dep.id } });
  if (after.status !== "FAILED") throw new Error(`status: ${after.status}`);
  if (!after.error?.includes("timed out")) throw new Error(`error: ${after.error}`);
  const siteAfter = await db.site.findUniqueOrThrow({ where: { id: site.id } });
  if (siteAfter.status !== "FAILED") throw new Error(`site status: ${siteAfter.status}`);
});
await check("stays BUILDING and logs progress under the timeout", async () => {
  const dep = await mkDeployment();
  await db.deploymentLog.create({
    data: { deploymentId: dep.id, level: "step", message: `[oci] dispatched at 2026-01-01T00:00:00Z on commit ${COMMIT.slice(0, 7)}`, createdAt: minutesAgo(5) },
  });
  await advanceOciBuild(db, dep.id, null);
  const after = await db.deployment.findUniqueOrThrow({ where: { id: dep.id } });
  if (after.status !== "BUILDING") throw new Error(`status: ${after.status}`);
  const logs = await db.deploymentLog.findMany({ where: { deploymentId: dep.id } });
  if (!logs.some((l) => l.message.includes("Container build in progress"))) throw new Error("no progress log");
});
await check("no-ops for deployments without an OCI marker", async () => {
  const dep = await mkDeployment();
  await db.deploymentLog.create({
    data: { deploymentId: dep.id, level: "info", message: "Queued — waiting for a NexoraEdge build runner…", createdAt: minutesAgo(60) },
  });
  await advanceOciBuild(db, dep.id, null);
  const after = await db.deployment.findUniqueOrThrow({ where: { id: dep.id } });
  if (after.status !== "BUILDING") throw new Error(`status: ${after.status}`);
});
await check("no-ops for non-BUILDING deployments", async () => {
  const dep = await mkDeployment();
  await db.deployment.update({ where: { id: dep.id }, data: { status: "IMAGE_READY" } });
  await db.deploymentLog.create({
    data: { deploymentId: dep.id, level: "step", message: `[oci] dispatched at 2026-01-01T00:00:00Z`, createdAt: minutesAgo(31) },
  });
  await advanceOciBuild(db, dep.id, null);
  const after = await db.deployment.findUniqueOrThrow({ where: { id: dep.id } });
  if (after.status !== "IMAGE_READY") throw new Error(`status: ${after.status}`);
});

// --- 5. GitHub mirroring (token present, stubbed api.github.com) ---
console.log("5. GitHub Actions mirroring");
await check("mirrors run status + current step while building", async () => {
  ghRunStatus = "in_progress";
  ghRunConclusion = null;
  const dep = await mkDeployment();
  await db.deploymentLog.create({
    data: { deploymentId: dep.id, level: "step", message: `[oci] dispatched at 2026-01-01T00:00:00Z on commit ${COMMIT.slice(0, 7)}`, createdAt: minutesAgo(2) },
  });
  await advanceOciBuild(db, dep.id, "ghp_testtoken");
  const after = await db.deployment.findUniqueOrThrow({ where: { id: dep.id } });
  if (after.status !== "BUILDING") throw new Error(`status: ${after.status}`);
  const logs = await db.deploymentLog.findMany({ where: { deploymentId: dep.id } });
  if (!logs.some((l) => l.message.includes("GitHub Actions run #99") && l.message.includes("in_progress"))) {
    throw new Error("run transition not logged");
  }
  if (!logs.some((l) => l.message === "OCI step: Build and push the image")) throw new Error("current step not logged");
});
await check("fails immediately on run failure with the failed step + link", async () => {
  ghRunStatus = "completed";
  ghRunConclusion = "failure";
  const dep = await mkDeployment();
  await db.deploymentLog.create({
    data: { deploymentId: dep.id, level: "step", message: `[oci] dispatched at 2026-01-01T00:00:00Z on commit ${COMMIT.slice(0, 7)}`, createdAt: minutesAgo(2) },
  });
  await advanceOciBuild(db, dep.id, "ghp_testtoken");
  const after = await db.deployment.findUniqueOrThrow({ where: { id: dep.id } });
  if (after.status !== "FAILED") throw new Error(`status: ${after.status}`);
  if (!after.error?.includes("(failed step: Build and push the image)")) throw new Error(`error: ${after.error}`);
  if (!after.error?.includes("actions/runs/99")) throw new Error("log link missing");
});

await db.$disconnect();
  // clean up the throwaway database
  for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
}

if (failures > 0) {
  console.log(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log("\nALL OCI-BUILD CHECKS PASSED");
globalThis.fetch = realFetch;
