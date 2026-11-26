import { manualRollbackEligibility, matchingVerifiedProductionAliases, isPublicRollbackProbeAddress, probeVerifiedProductionAlias } from "../src/lib/providers/manual-rollback";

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
check("accepts a public IPv4 address", isPublicRollbackProbeAddress("1.1.1.1"));
check("rejects IPv4 loopback", !isPublicRollbackProbeAddress("127.0.0.1"));
check("rejects RFC1918 private IPv4", !isPublicRollbackProbeAddress("10.0.0.5"));
check("rejects link-local IPv4", !isPublicRollbackProbeAddress("169.254.1.1"));
check("rejects carrier-grade NAT IPv4", !isPublicRollbackProbeAddress("100.64.0.1"));
check("accepts global-unicast IPv6", isPublicRollbackProbeAddress("2606:4700:4700::1111"));
check("rejects IPv6 unique-local", !isPublicRollbackProbeAddress("fd00::1"));
check("rejects IPv6 documentation range", !isPublicRollbackProbeAddress("2001:db8::1"));
check("rejects IPv6 benchmarking range", !isPublicRollbackProbeAddress("2001:2::1"));
check("rejects reserved ORCHID IPv6 range", !isPublicRollbackProbeAddress("2001:10::1"));
check("rejects reserved ORCHIDv2 IPv6 range", !isPublicRollbackProbeAddress("2001:20::1"));
check("rejects IPv6 documentation prefix", !isPublicRollbackProbeAddress("3fff::1"));
check("does not probe aliases outside the verified domain allowlist", !(await probeVerifiedProductionAlias("attacker.example.net", ["example.com"])).healthy);
if (failures) process.exit(1);
console.log("ALL MANUAL ROLLBACK POLICY TESTS PASSED");
