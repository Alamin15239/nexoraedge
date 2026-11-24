import { manualRollbackEligibility } from "../src/lib/providers/manual-rollback";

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
if (failures) process.exit(1);
console.log("ALL MANUAL ROLLBACK POLICY TESTS PASSED");
