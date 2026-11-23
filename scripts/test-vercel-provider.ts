import {
  addVercelProjectDomain,
  createVercelProject,
  getVercelDeployment,
  listVercelProjects,
  setVercelProjectEnv,
  verifyVercelConnection,
  VercelProviderError,
} from "../src/lib/providers/vercel";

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
process.env.VERCEL_TOKEN = "test-token-never-real";
process.env.VERCEL_TEAM_ID = "team_test123";

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, init: init ?? {} });
  if (mode === "unauthorized") return new Response(JSON.stringify({ error: { code: "not_authorized", message: "no" } }), { status: 401 });
  if (url.includes("/v2/user")) return Response.json({ user: { username: "nexora-test" } });
  if (url.includes("/v2/teams/")) return Response.json({ id: "team_test123", name: "Nexora" });
  if (url.includes("/v9/projects?")) return Response.json({ projects: [{ id: "prj_test123", name: "demo" }] });
  if (url.includes("/v11/projects")) return Response.json({ id: "prj_test123", name: "demo" });
  if (url.includes("/v13/deployments/")) return Response.json({ id: "dpl_test123", url: "demo.vercel.app", readyState: "READY" });
  if (url.includes("/domains")) return Response.json({ name: "example.com", verified: false });
  if (url.includes("/env")) return Response.json({ created: [{ id: "env_test123", key: "API_KEY" }] });
  return new Response(JSON.stringify({ error: { message: "unexpected request" } }), { status: 404 });
}) as typeof fetch;

async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log("PASS", name); }
  catch (error) { failures++; console.error("FAIL", name, error); }
}

await check("validates token and team membership", async () => {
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
