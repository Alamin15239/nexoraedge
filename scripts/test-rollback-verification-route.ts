import { mock } from "bun:test";

let currentUser: any = { id: "admin_1", role: "ADMIN" };
let site: any = { id: "site_1", status: "ERROR", hostingProvider: "vercel", providerProjectId: "prj_1" };
let target: any = { id: "dep_old", providerDeploymentId: "dpl_old" };
let domains: any[] = [{ domain: "example.com" }, { domain: "www.example.com" }];
let audit: any = { id: 1 };
let remote: any = { projectId: "prj_1", target: "production", readyState: "READY" };
let aliases: any[] = [{ alias: "example.com" }, { alias: "www.example.com" }];
let healthByAlias: Record<string, boolean> = { "example.com": true, "www.example.com": true };
let providerEnabled = true;
let updateCount = 1;
let updateCalls = 0;
let logCalls = 0;

const db: any = {
  site: {
    findUnique: async () => site,
    updateMany: async () => { updateCalls++; return { count: updateCount }; },
  },
  deployment: { findFirst: async () => target },
  siteDomain: { findMany: async () => domains },
  deploymentLog: {
    findFirst: async () => audit,
    create: async () => { logCalls++; return { id: 2 }; },
  },
  $transaction: async (callback: (tx: any) => Promise<any>) => callback({
    site: { updateMany: db.site.updateMany },
    deploymentLog: { create: db.deploymentLog.create },
  }),
};
const provider = {
  getDeployment: async () => remote,
  listDeploymentAliases: async () => aliases,
};
mock.module("@/lib/auth", () => ({ getSessionUser: async () => currentUser }));
mock.module("@/lib/db", () => ({ getDb: () => db }));
mock.module("@/lib/providers/registry", () => ({
  getHostingProvider: () => {
    if (!providerEnabled) throw new Error("disabled");
    return provider;
  },
}));
mock.module("@/lib/providers/manual-rollback", () => ({
  matchingVerifiedProductionAliases: (expected: string[], assigned: string[]) =>
    [...new Set(assigned.map((x) => x.toLowerCase()))].filter((x) => expected.map((y) => y.toLowerCase()).includes(x)),
  probeVerifiedProductionAlias: async (alias: string) => ({
    healthy: healthByAlias[alias] ?? false,
    status: healthByAlias[alias] ? 200 : 503,
  }),
}));

const { POST } = await import("../src/app/api/admin/hosting/rollback/verify/route");

function reset() {
  currentUser = { id: "admin_1", role: "ADMIN" };
  site = { id: "site_1", status: "ERROR", hostingProvider: "vercel", providerProjectId: "prj_1" };
  target = { id: "dep_old", providerDeploymentId: "dpl_old" };
  domains = [{ domain: "example.com" }, { domain: "www.example.com" }];
  audit = { id: 1 };
  remote = { projectId: "prj_1", target: "production", readyState: "READY" };
  aliases = [{ alias: "example.com" }, { alias: "www.example.com" }];
  healthByAlias = { "example.com": true, "www.example.com": true };
  providerEnabled = true;
  updateCount = 1;
  updateCalls = 0;
  logCalls = 0;
}

async function call(body: unknown = { siteId: "site_1", deploymentId: "dep_old" }) {
  const request = new Request("https://nexora.test/api/admin/hosting/rollback/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await POST(request as any);
  return { response, data: await response.json() as any };
}
function check(name: string, condition: boolean) {
  if (!condition) throw new Error("FAIL " + name);
  console.log("PASS", name);
}

reset();
currentUser = null;
check("rejects unauthenticated verification", (await call()).response.status === 401);
reset();
currentUser = { id: "customer_1", role: "CUSTOMER" };
check("rejects non-admin verification", (await call()).response.status === 403);
reset();
site = null;
check("rejects unknown site", (await call()).response.status === 404);
reset();
site.status = "SUSPENDED";
check("does not reactivate suspended site", (await call()).response.status === 409 && updateCalls === 0);
reset();
site.hostingProvider = "nexora-static";
check("rejects non-Vercel site", (await call()).response.status === 409);
reset();
target = null;
check("rejects missing deployment target", (await call()).response.status === 404);
reset();
audit = null;
check("requires an accepted administrator rollback audit", (await call()).response.status === 409);
reset();
domains = [];
check("keeps recovery pending without verified domains", (await call()).data.status === "ROLLBACK_PENDING" && updateCalls === 0);
reset();
providerEnabled = false;
check("respects disabled customer hosting gate", (await call()).response.status === 403);
reset();
remote = { ...remote, projectId: "prj_other" };
check("does not activate site for deployment in another project", (await call()).data.status === "ROLLBACK_PENDING" && updateCalls === 0);
reset();
remote = { ...remote, readyState: "BUILDING" };
check("waits for target deployment READY state", (await call()).data.status === "ROLLBACK_PENDING" && updateCalls === 0);
reset();
aliases = [{ alias: "example.com" }];
check("requires every verified domain alias", (await call()).data.status === "ROLLBACK_PENDING" && updateCalls === 0);
reset();
healthByAlias["www.example.com"] = false;
check("does not activate site when any domain health check fails", (await call()).data.status === "ROLLBACK_PENDING" && updateCalls === 0);
reset();
const success = await call();
check("marks site active only after project, aliases, and all HTTPS checks pass", success.data.status === "ROLLBACK_VERIFIED" && success.data.rollbackCompleted === true && updateCalls === 1 && logCalls === 1);
reset();
updateCount = 0;
check("does not report success when site state changes concurrently", (await call()).data.status === "ROLLBACK_PENDING" && logCalls === 0);
console.log("ROLLBACK VERIFICATION ROUTE TESTS PASSED");
