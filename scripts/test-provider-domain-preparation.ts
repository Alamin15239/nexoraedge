import { providerDomainPreparationProblem } from "../src/lib/providers/domain-preparation";

type State = { hostingProvider: string; providerProjectId: string | null; domainSiteId: string | null; domainStatus: string | null };

const valid: State = {
  hostingProvider: "nexora-static",
  providerProjectId: "prj_existing",
  domainSiteId: "site_123",
  domainStatus: "VERIFIED",
};
const cases: Array<[string, State, string | null]> = [
  ["verified owned domain is allowed", valid, null],
  ["active owned domain is allowed", { ...valid, domainStatus: "ACTIVE" }, null],
  ["unverified domain is rejected", { ...valid, domainStatus: "PENDING" }, "Verify the domain"],
  ["foreign domain is rejected", { ...valid, domainSiteId: "other_site" }, "Add and verify"],
  ["missing domain is rejected", { ...valid, domainSiteId: null }, "Add and verify"],
  ["missing provider project is rejected", { ...valid, providerProjectId: null }, "Provision the provider project"],
  ["provider-assigned site is rejected", { ...valid, hostingProvider: "vercel" }, "before provider activation"],
];

for (const [name, state, expected] of cases) {
  const result = providerDomainPreparationProblem(state, "site_123");
  if (expected === null ? result !== null : !result?.includes(expected)) {
    throw new Error(`${name}: unexpected result ${String(result)}`);
  }
}
console.log("PROVIDER DOMAIN PREPARATION TESTS PASSED");
