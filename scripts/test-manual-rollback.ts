import { manualRollbackEligibility, matchingVerifiedProductionAliases, probeVerifiedProductionAlias } from "../src/lib/providers/manual-rollback";

let failures = 0;
function check(name: string, condition: boolean) {
  if (!condition) { failures++; console.error("FAIL", name); }
  else console.log("PASS", name);
}
const site = { status: "ACTIVE", hostingProvider: "vercel", providerProjectId: "prj_site123" };
const target = { id: "dep_old", status: "SUCCESS", hostingProvider: "vercel", providerTarget: "production", providerDeploymentId: "dpl_old123" };
check("allows an older successful production deployment", manualRollbackEligibility({ site, target, latestProductionDeploymentId: "dep_current" }) === null);
check("rejects suspended sites", manualRollbackEligibility({ site: { ...site, status: "SUSPENDED" }, target, latestProductionDeploymentId: "dep_current" }) !== null);
check("rejects a site assigned to another provider", manualRollbackEligibility({ site: { ...site, hostingProvider: "nexora-static" }, target, latestProductionDeploymentId: "dep_current" }) !== null);
check("rejects missing provider projects", manualRollbackEligibility({ site: { ...site, providerProjectId: null }, target, latestProductionDeploymentId: "dep_current" }) !== null);
check("rejects preview deployments", manualRollbackEligibility({ site, target: { ...target, providerTarget: "preview" }, latestProductionDeploymentId: "dep_current" }) !== null);
check("rejects unsuccessful deployments", manualRollbackEligibility({ site, target: { ...target, status: "FAILED" }, latestProductionDeploymentId: "dep_current" }) !== null);
check("rejects providerless deployments", manualRollbackEligibility({ site, target: { ...target, providerDeploymentId: null }, latestProductionDeploymentId: "dep_current" }) !== null);
check("rejects the latest successful production deployment", manualRollbackEligibility({ site, target, latestProductionDeploymentId: "dep_old" }) !== null);

check("matches only aliases verified for this exact site", matchingVerifiedProductionAliases(["www.example.com", "example.com"], ["www.example.com", "attacker.example.net", "WWW.EXAMPLE.COM"]).join(",") === "www.example.com");
check("does not match an alias from another site", matchingVerifiedProductionAliases(["example.com"], ["attacker.example.net"]).length === 0);
const originalFetch = globalThis.fetch;
try {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("ok", { status: 200 }); }) as typeof fetch;
  const blocked = await probeVerifiedProductionAlias("attacker.example.net", ["example.com"]);
  check("does not probe aliases outside the verified domain allowlist", !blocked.healthy && calls === 0);
  const healthy = await probeVerifiedProductionAlias("www.example.com", ["www.example.com"]);
  check("probes a verified production alias over HTTPS", healthy.healthy && healthy.status === 200 && calls === 1);
  globalThis.fetch = (async () => new Response("redirect", { status: 302 })) as typeof fetch;
  const redirect = await probeVerifiedProductionAlias("www.example.com", ["www.example.com"]);
  check("fails closed on production alias redirects", !redirect.healthy && redirect.status === 302);
} finally {
  globalThis.fetch = originalFetch;
}
if (failures) process.exit(1);
console.log("ALL MANUAL ROLLBACK POLICY TESTS PASSED");
