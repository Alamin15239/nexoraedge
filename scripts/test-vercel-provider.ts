import {
  addVercelProjectDomain,
  createVercelStandaloneProject,
  createVercelStaticDeployment,
  createVercelDeploymentFromFiles,
  createVercelProject,
  getVercelDeployment,
  getVercelProjectDomain,
  listVercelProjects,
  setVercelProjectEnv,
  verifyVercelConnection,
  verifyVercelProjectDomain,
  VercelProviderError,
  promoteVercelDeployment,
  removeVercelProjectDomain,
  rollbackVercelDeployment,
  vercelHostingProvider,
} from "../src/lib/providers/vercel";

import { selectHostingProvider } from "../src/lib/providers/contract";
import { submitProviderStaticFiles } from "../src/lib/providers/publish-static";
import { getHostingProvider, getHostingProviderForProjectProvisioning, isHostingProjectProvisioningEnabled, isHostingProviderEnabled } from "../src/lib/providers/registry";
import { mapProviderDeploymentState, normalizeProviderDeploymentUrl, probeProviderDeployment, syncProviderDeployment } from "../src/lib/providers/sync-deployment";

let failures = 0;
function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}
async function rejects(fn: () => Promise<unknown>, message: string) {
  try { await fn(); } catch (error) {
    assert(error instanceof VercelProviderError, "Expected VercelProviderError");
    return;
  }
  throw new Error(message);
}

const originalFetch = globalThis.fetch;
const calls: Array<{ url: string; init: RequestInit }> = [];
let mode: "ok" | "unauthorized" = "ok";
let mockedRemoteTarget = "preview";
let mockedHealthStatus = 200;
let mockedRollbackFailure = false;
let mockedPromotionFailure = false;
process.env.VERCEL_TOKEN = "test-token-never-real";
process.env.VERCEL_TEAM_ID = "team_test123";
delete process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING;
delete process.env.NEXORA_ENABLE_VERCEL_PROJECT_PROVISIONING;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, init: init ?? {} });
  if (mode === "unauthorized") return new Response(JSON.stringify({ error: { code: "not_authorized", message: "no" } }), { status: 401 });
  if (url.includes("/v2/user")) return Response.json({ user: { username: "nexora-test" } });
  if (url.includes("/v2/deployments/dpl_test123/aliases")) return Response.json({ aliases: [{ alias: "www.example.com" }] });
  if (url.includes("/v2/teams/")) return Response.json({ id: "team_test123", name: "Nexora" });
  if (url.includes("/v9/projects?")) return Response.json({ projects: [{ id: "prj_test123", name: "demo" }] });
  if (url.includes("/v11/projects")) return Response.json({ id: "prj_test123", name: "demo" });
  if (url.includes("/v2/files")) return new Response(JSON.stringify({ urls: [] }), { status: 200 });
  if (url.includes("/v10/projects/") && url.includes("/promote/")) {
    if (mockedPromotionFailure) return new Response(JSON.stringify({ error: { message: "promotion unavailable" } }), { status: 503 });
    return Response.json({ id: "dpl_test123", readyState: "PROMOTING" });
  }
  if (url.includes("/v1/projects/") && url.includes("/rollback/")) {
    if (mockedRollbackFailure) return new Response(JSON.stringify({ error: { message: "rollback unavailable" } }), { status: 503 });
    return Response.json({ id: "dpl_test123", readyState: "ROLLING_BACK" });
  }
  if (url.includes("/v9/projects/prj_test123/domains/www.example.com/verify")) return Response.json({ verified: true });
  if (url.includes("/v9/projects/prj_test123/domains/www.example.com")) return Response.json({ name: "www.example.com", verified: false, verification: [{ type: "TXT", domain: "_vercel.www.example.com", value: "verify-123" }] });
  if (url.includes("/v13/deployments/dpl_test123")) return Response.json({ id: "dpl_test123", url: "demo.vercel.app", readyState: "READY", target: mockedRemoteTarget });
  if (url.startsWith("https://demo.vercel.app")) return new Response("site", { status: mockedHealthStatus });
  if (url.includes("/v13/deployments/")) return Response.json({ id: "dpl_test123", url: "demo.vercel.app", readyState: "READY", target: mockedRemoteTarget });
  if (url.includes("/v13/deployments")) return Response.json({ id: "dpl_test123", url: "demo.vercel.app", readyState: "READY" });
  if (url.includes("/domains")) return Response.json({ name: "example.com", verified: false });
  if (url.includes("/env")) return Response.json({ created: [{ id: "env_test123", key: "API_KEY" }] });
  return new Response(JSON.stringify({ error: { message: "unexpected request" } }), { status: 404 });
}) as typeof fetch;

async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log("PASS", name); }
  catch (error) { failures++; console.error("FAIL", name, error); }
}

await check("exposes Vercel through the provider-neutral contract", async () => {
  assert(vercelHostingProvider.id === "vercel", "provider id mismatch");
  assert(selectHostingProvider([vercelHostingProvider], "vercel") === vercelHostingProvider, "provider selection failed");
  assert(typeof vercelHostingProvider.deployStaticFiles === "function" && typeof vercelHostingProvider.listDeploymentAliases === "function" && typeof vercelHostingProvider.addDomain === "function" && typeof vercelHostingProvider.removeDomain === "function", "provider contract incomplete");
  try { selectHostingProvider([vercelHostingProvider], "missing"); throw new Error("unknown provider accepted"); } catch (error) { assert(error instanceof Error && error.message.includes("not configured"), "wrong provider selection error"); }
});
await check("normalizes provider deployment URLs safely", async () => {
  assert(normalizeProviderDeploymentUrl("example.vercel.app") === "https://example.vercel.app/", "host URL was not normalized");
  assert(normalizeProviderDeploymentUrl("https://example.com/path") === null, "non-Vercel host accepted");
  assert(normalizeProviderDeploymentUrl("http://demo.vercel.app") === null, "insecure provider URL accepted");
  assert(normalizeProviderDeploymentUrl("javascript:alert(1)") === null, "unsafe protocol accepted");
  assert(normalizeProviderDeploymentUrl("https://user:pass@example.com") === null, "credential URL accepted");
  assert(normalizeProviderDeploymentUrl("") === null, "empty URL accepted");
});
await check("keeps empty-project provisioning behind a separate admin feature gate", async () => {
  assert(!isHostingProjectProvisioningEnabled("vercel"), "project provisioning unexpectedly enabled");
  let blocked = false;
  try { getHostingProviderForProjectProvisioning("vercel"); } catch (error) { blocked = error instanceof Error && error.message.includes("disabled"); }
  assert(blocked, "project provisioning gate did not block");
  process.env.NEXORA_ENABLE_VERCEL_PROJECT_PROVISIONING = "true";
  assert(isHostingProjectProvisioningEnabled("vercel"), "project provisioning flag ignored");
  assert(getHostingProviderForProjectProvisioning("vercel") === vercelHostingProvider, "wrong project provisioning provider");
  assert(!isHostingProviderEnabled("vercel"), "project provisioning enabled customer hosting");
  delete process.env.NEXORA_ENABLE_VERCEL_PROJECT_PROVISIONING;
});
await check("maps provider deployment lifecycle states", async () => {
  assert(mapProviderDeploymentState("READY").status === "SUCCESS", "READY did not map to SUCCESS");
  assert(mapProviderDeploymentState("ERROR").status === "FAILED", "ERROR did not map to FAILED");
  assert(mapProviderDeploymentState("CANCELED").status === "CANCELED", "CANCELED did not map");
  assert(mapProviderDeploymentState("BUILDING").status === "BUILDING", "BUILDING did not map");
  assert(mapProviderDeploymentState("UNKNOWN").status === null, "unknown state was guessed");
});
await check("requires a successful HTTP smoke test before deployment activation", async () => {
  const prior = globalThis.fetch;
  try {
    let requestInit: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestInit = init;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const healthy = await probeProviderDeployment("https://demo.vercel.app");
    assert(healthy.healthy && healthy.status === 200, "healthy deployment was rejected");
    assert(requestInit?.redirect === "manual" && requestInit?.method === "GET", "smoke test did not use safe GET/manual redirect");
    globalThis.fetch = (async () => new Response("not ready", { status: 503 })) as typeof fetch;
    const unhealthy = await probeProviderDeployment("https://demo.vercel.app");
    assert(!unhealthy.healthy && unhealthy.status === 503, "unhealthy deployment was accepted");
    let called = false;
    globalThis.fetch = (async () => { called = true; return new Response("bad"); }) as typeof fetch;
    const invalid = await probeProviderDeployment("https://example.com");
    assert(!invalid.healthy && !called, "smoke test fetched an untrusted host");
  } finally {
    globalThis.fetch = prior;
  }
});
await check("promotes only after staging health checks and rolls back an unhealthy production release", async () => {
  process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING = "true";
  mockedRemoteTarget = "preview";
  mockedHealthStatus = 200;
  calls.length = 0;
  const updates: Array<Record<string, unknown>> = [];
  let siteStatus = "";
  const row = { id: "dep_1", siteId: "site_1", repoUrl: "https://github.com/owner/repo", branch: "main", fileCount: 1, totalSize: 10, hostingProvider: "vercel", providerDeploymentId: "dpl_test123", providerStatus: "READY", status: "DEPLOYING", site: { providerProjectId: "prj_test123" } };
  const fakeDb = {
    deployment: {
      findUnique: async () => row,
      updateMany: async (args: any) => { updates.push(args.data); return { count: 1 }; },
      findFirst: async () => null,
    },
    deploymentLog: { create: async () => ({}) },
    site: { updateMany: async (args: any) => { siteStatus = args.data.status; return { count: 1 }; } },
  } as any;
  try {
    await syncProviderDeployment(fakeDb, "dep_1");
    const promotionPath = "/v10/projects/prj_test123/promote/dpl_test123";
    assert(calls.filter((call) => call.url.includes(promotionPath)).length === 1, "healthy preview was not promoted exactly once");
    assert(updates.some((data) => data.providerStatus === "PROMOTING") && !updates.some((data) => data.status === "SUCCESS"), "preview was marked successful before production promotion");
    // Simulate another poll while Vercel still reports target=preview and the
    // first promotion request is already accepted.
    row.providerStatus = "PROMOTING";
    await syncProviderDeployment(fakeDb, "dep_1");
    assert(calls.filter((call) => call.url.includes(promotionPath)).length === 1, "promotion was submitted repeatedly while already in progress");
    // A provider rejection is not persisted as PROMOTING, so a later poll
    // retries rather than permanently wedging the deployment.
    const retryRow = { ...row, id: "dep_retry", providerStatus: "READY" };
    const retryDb = {
      deployment: {
        findUnique: async () => retryRow,
        updateMany: async () => ({ count: 1 }),
        findFirst: async () => null,
      },
      deploymentLog: { create: async () => ({}) },
      site: { updateMany: async () => ({ count: 1 }) },
    } as any;
    calls.length = 0;
    mockedPromotionFailure = true;
    await syncProviderDeployment(retryDb, "dep_retry");
    assert(calls.filter((call) => call.url.includes(promotionPath)).length === 1, "failed promotion request was not attempted");
    mockedPromotionFailure = false;
    await syncProviderDeployment(retryDb, "dep_retry");
    assert(calls.filter((call) => call.url.includes(promotionPath)).length === 2, "failed promotion request was not retried");
    mockedRemoteTarget = "production";
    await syncProviderDeployment(fakeDb, "dep_1");
    assert(updates.some((data) => data.status === "SUCCESS"), "production deployment was not marked successful after recheck");
    assert(siteStatus === "ACTIVE", "healthy production site was not activated");
    mockedHealthStatus = 503;
    let rollbackSiteStatus = "";
    let rollbackLastError = "";
    const failedStatus: { current?: Record<string, unknown> } = {};
    let rollbackCandidateQuery: any;
    const failingDb = {
      deployment: {
        findUnique: async () => ({ ...row, id: "dep_2", providerDeploymentId: "dpl_test123" }),
        updateMany: async (args: any) => { failedStatus.current = args.data; return { count: 1 }; },
        findFirst: async (args: any) => {
          rollbackCandidateQuery = args;
          return { providerDeploymentId: "dpl_test123", providerTarget: "production" };
        },
      },
      deploymentLog: { create: async () => ({}) },
      site: {
        findUnique: async () => ({ status: "ACTIVE" }),
        update: async (args: any) => { rollbackSiteStatus = args.data.status; rollbackLastError = args.data.lastError; return {}; },
      },
    } as any;
    await syncProviderDeployment(failingDb, "dep_2");
    assert(rollbackCandidateQuery?.where?.providerTarget === "production", "automatic rollback did not restrict candidates to production releases");
    assert(rollbackCandidateQuery?.where?.status === "SUCCESS" && rollbackCandidateQuery?.where?.providerDeploymentId?.not === null, "automatic rollback candidate was not required to be successful and provider-backed");
    assert(calls.some((call) => call.url.includes("/v1/projects/prj_test123/rollback/dpl_test123")), "unhealthy production release did not request rollback");
    assert(failedStatus.current?.status === "FAILED" && rollbackSiteStatus === "FAILED", "accepted rollback request was incorrectly treated as verified recovery");
    assert(rollbackLastError.includes("not yet verified"), "rollback recovery verification warning is missing");
    mockedRollbackFailure = true;
    rollbackSiteStatus = "";
    rollbackLastError = "";
    calls.length = 0;
    await syncProviderDeployment(failingDb, "dep_2");
    assert(rollbackSiteStatus === "FAILED" && rollbackLastError.includes("Manual recovery may be required"), "failed rollback did not mark the site for manual recovery");
    assert(!calls.some((call) => call.url.includes("/rollback/") && call.init.method !== "POST"), "failed rollback used an unexpected request method");
    mockedRollbackFailure = false;
  } finally {
    delete process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING;
    mockedRemoteTarget = "preview";
    mockedHealthStatus = 200;
    mockedRollbackFailure = false;
    mockedPromotionFailure = false;
  }
});
await check("keeps Vercel customer hosting explicitly disabled by default", async () => {
  assert(!isHostingProviderEnabled("vercel"), "Vercel unexpectedly enabled by credentials alone");
  let blocked = false;
  try { getHostingProvider("vercel"); } catch (error) { blocked = error instanceof Error && error.message.includes("disabled"); }
  assert(blocked, "disabled Vercel provider was returned");
  process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING = "true";
  assert(isHostingProviderEnabled("vercel"), "explicit enable flag was ignored");
  assert(getHostingProvider("vercel") === vercelHostingProvider, "registry returned wrong provider");
  delete process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING;
});
await check("validates token and team membership", async () => {
  calls.length = 0;
  const result = await verifyVercelConnection();
  assert(result.connected && result.teamId === "team_test123" && result.account === "nexora-test", "wrong connection result");
  assert(calls.every((c) => new Headers(c.init.headers).get("authorization") === "Bearer test-token-never-real"), "missing bearer auth");
  assert(calls.every((c) => new URL(c.url).searchParams.get("teamId") === "team_test123"), "missing team scope");
});
await check("lists projects without exposing token", async () => {
  const result = await listVercelProjects("demo");
  assert(result[0]?.id === "prj_test123", "project not returned");
});
await check("creates a GitHub-linked project", async () => {
  const result = await createVercelProject({ name: "Demo Site", repo: "owner/repo", framework: "nextjs" });
  assert(result.id === "prj_test123", "project not created");
  const call = calls.find((c) => c.url.includes("/v11/projects"));
  assert(Boolean(call), "create project request missing");
  const body = JSON.parse(String(call?.init.body));
  assert(body.gitRepository.repo === "owner/repo" && body.gitRepository.type === "github", "Git repository not linked");
});
await check("creates an unlinked customer project", async () => {
  const result = await createVercelStandaloneProject({ name: "Customer Site" });
  assert(result.id === "prj_test123", "standalone project not created");
  const call = calls.find((c) => c.url.includes("/v11/projects") && JSON.parse(String(c.init.body)).name === "customer-site");
  assert(Boolean(call), "standalone project request missing");
  assert(!("gitRepository" in JSON.parse(String(call?.init.body))), "standalone project unexpectedly linked to GitHub");
});
await check("creates a preview deployment from Nexora-built static files", async () => {
  calls.length = 0;
  const result = await createVercelStaticDeployment({
    projectId: "prj_test123",
    projectName: "customer-site",
    files: [{ path: "index.html", content: new TextEncoder().encode("<h1>Nexora</h1>") }],
  });
  assert(result.id === "dpl_test123" && result.readyState === "READY", "deployment response mismatch");
  const call = calls.find((c) => c.init.method === "POST" && c.url.includes("/v13/deployments"));
  assert(Boolean(call), "deployment request missing");
  const body = JSON.parse(String(call?.init.body));
  assert(body.project === "prj_test123" && body.target === "preview", "project or preview target mismatch");
  assert(body.files[0].file === "index.html" && body.files[0].encoding === "base64", "static file not encoded correctly");
  await rejects(() => createVercelStaticDeployment({ projectId: "bad", projectName: "site", files: [{ path: "index.html", content: new Uint8Array([1]) }] }), "invalid project id accepted");
  await rejects(() => createVercelStaticDeployment({ projectId: "prj_test123", projectName: "site", files: [{ path: "../secret", content: new Uint8Array([1]) }] }), "unsafe file path accepted");
});
await check("detaches a Vercel domain from its project safely", async () => {
  calls.length = 0;
  await removeVercelProjectDomain("prj_test123", "www.example.com");
  const call = calls.find((item) => item.url.includes("/v9/projects/prj_test123/domains/www.example.com"));
  assert(call?.init.method === "DELETE", "domain detach did not use DELETE");
  let rejected = false;
  try { await removeVercelProjectDomain("bad", "www.example.com"); } catch (error) { rejected = error instanceof VercelProviderError; }
  assert(rejected, "invalid project ID accepted for domain detach");
});
await check("retrieves and triggers Vercel ownership verification challenges", async () => {
  calls.length = 0;
  const domain = await getVercelProjectDomain("prj_test123", "www.example.com");
  assert(domain.verified === false && domain.verification?.[0]?.value === "verify-123", "Vercel TXT ownership challenge was not returned");
  await verifyVercelProjectDomain("prj_test123", "www.example.com");
  assert(calls.some((call) => call.url.includes("/v9/projects/prj_test123/domains/www.example.com/verify") && call.init.method === "POST"), "Vercel ownership verification was not triggered");
});
await check("lists aliases currently assigned to a deployment", async () => {
  calls.length = 0;
  const aliases = await vercelHostingProvider.listDeploymentAliases("dpl_test123");
  assert(Array.isArray(aliases) && aliases.some((item) => item.alias === "www.example.com"), "deployment alias was not returned");
  const call = calls.find((item) => item.url.includes("/v2/deployments/dpl_test123/aliases"));
  assert(call?.init.method === undefined || call?.init.method === "GET", "alias lookup was not read-only");
  await rejects(() => vercelHostingProvider.listDeploymentAliases("bad"), "invalid deployment ID accepted for alias lookup");
});
await check("promotes staged deployments and rolls back to a previous production release", async () => {
  calls.length = 0;
  await promoteVercelDeployment("prj_test123", "dpl_test123");
  await rollbackVercelDeployment("prj_test123", "dpl_test123", "test rollback");
  const promote = calls.find((call) => call.url.includes("/v10/projects/prj_test123/promote/dpl_test123"));
  const rollback = calls.find((call) => call.url.includes("/v1/projects/prj_test123/rollback/dpl_test123"));
  assert(promote?.init.method === "POST", "promotion did not use POST");
  assert(rollback?.init.method === "POST" && new URL(rollback.url).searchParams.get("description") === "test rollback", "rollback request was malformed");
  await rejects(() => promoteVercelDeployment("bad", "dpl_test123"), "invalid promotion project accepted");
  await rejects(() => rollbackVercelDeployment("prj_test123", "bad"), "invalid rollback deployment accepted");
});
await check("publishes customer provider releases as staged previews", async () => {
  process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING = "true";
  calls.length = 0;
  const saved: { current?: Record<string, unknown> } = {};
  const fakeDb = {
    site: { findUnique: async () => ({ id: "site_1", subdomain: "customer", hostingProvider: "vercel", providerProjectId: "prj_test123", providerProjectName: "customer" }) },
    deployment: {
      findUnique: async () => ({ status: "DEPLOYING", hostingProvider: "vercel" }),
      updateMany: async (args: any) => { saved.current = args.data; return { count: 1 }; },
    },
    deploymentLog: { create: async () => ({}) },
  } as any;
  try {
    await submitProviderStaticFiles(fakeDb, "site_1", "dep_1", new Map([["index.html", { data: new TextEncoder().encode("<h1>stage</h1>"), contentType: "text/html" }]]));
    const call = calls.find((item) => item.url.includes("/v13/deployments?"));
    assert(Boolean(call), "staged deployment API was not called");
    assert(JSON.parse(String(call?.init.body)).target === "preview", "customer release was sent directly to production");
    assert(saved.current?.providerTarget === "preview", "staged target was not persisted");
  } finally {
    delete process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING;
  }
});
await check("uploads full static snapshots by SHA and creates a deployment", async () => {
  calls.length = 0;
  const result = await createVercelDeploymentFromFiles({
    projectId: "prj_test123",
    projectName: "customer-site",
    files: [
      { path: "index.html", content: new TextEncoder().encode("<h1>Nexora</h1>") },
      { path: "assets/app.js", content: new TextEncoder().encode("console.log('ok')") },
    ],
  });
  assert(result.id === "dpl_test123", "deployment not returned");
  const uploads = calls.filter((c) => c.url.includes("/v2/files"));
  assert(uploads.length === 2, "not all files uploaded");
  for (const upload of uploads) {
    const headers = new Headers(upload.init.headers);
    assert(Boolean(headers.get("x-vercel-digest")), "SHA-1 digest header missing");
    assert(headers.get("content-type") === "application/octet-stream", "binary upload content type missing");
    assert(new URL(upload.url).searchParams.get("teamId") === "team_test123", "upload missing team scope");
  }
  const deploymentCall = calls.find((c) => c.url.includes("/v13/deployments?"));
  assert(Boolean(deploymentCall), "deployment creation request missing");
  const body = JSON.parse(String(deploymentCall?.init.body));
  assert(body.files.length === 2 && body.files.every((f: { sha?: string; size?: number }) => f.sha && typeof f.size === "number"), "deployment file references missing");
  assert(body.project === "prj_test123" && body.target === "preview", "project or preview target mismatch");
  await rejects(() => createVercelDeploymentFromFiles({ projectId: "prj_test123", projectName: "site", files: [{ path: "../bad", content: new Uint8Array([1]) }] }), "unsafe path accepted");
  await rejects(() => createVercelDeploymentFromFiles({ projectId: "prj_test123", projectName: "site", files: [{ path: "assets\\..\\secret.txt", content: new Uint8Array([1]) }] }), "backslash path traversal accepted");
  await rejects(() => createVercelDeploymentFromFiles({ projectId: "prj_test123", projectName: "site", files: [{ path: "same.txt", content: new Uint8Array([1]) }, { path: "same.txt", content: new Uint8Array([2]) }] }), "duplicate path accepted");
});
await check("reads deployment status", async () => {
  const result = await getVercelDeployment("dpl_test123");
  assert(result.readyState === "READY", "deployment status mismatch");
});
await check("validates and adds domains", async () => {
  const result = await addVercelProjectDomain("prj_test123", "www.example.com");
  assert(result.name === "example.com" || result.name === "www.example.com", "domain response mismatch");
  await rejects(() => addVercelProjectDomain("bad-id", "example.com"), "invalid project id accepted");
  await rejects(() => addVercelProjectDomain("prj_test123", "not a domain"), "invalid domain accepted");
});
await check("writes encrypted environment variables with strict validation", async () => {
  const result = await setVercelProjectEnv({ projectId: "prj_test123", key: "API_KEY", value: "secret", target: ["production"] });
  assert(result.key === "API_KEY", "env variable not returned");
  const call = calls.find((c) => c.url.includes("/env"));
  const body = JSON.parse(String(call?.init.body));
  assert(body.type === "encrypted" && body.value === "secret", "secret env value not encrypted by API type");
  await rejects(() => setVercelProjectEnv({ projectId: "prj_test123", key: "VERCEL_TOKEN", value: "secret", target: ["production"] }), "reserved variable accepted");
});
await check("normalizes authorization failures", async () => {
  mode = "unauthorized";
  await rejects(() => verifyVercelConnection(), "unauthorized token accepted");
});

globalThis.fetch = originalFetch;
delete process.env.VERCEL_TOKEN;
delete process.env.VERCEL_TEAM_ID;
if (failures) process.exit(1);
console.log("ALL VERCEL PROVIDER TESTS PASSED");
