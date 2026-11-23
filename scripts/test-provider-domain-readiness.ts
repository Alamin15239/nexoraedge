import { providerDomainReadiness } from "../src/lib/providers/domain-readiness";

const cases = [
  ["fully configured", { attached: true, providerVerified: true, dnsMisconfigured: false }, true],
  ["not attached", { attached: false, providerVerified: false, dnsMisconfigured: true }, false],
  ["provider verification pending", { attached: true, providerVerified: false, dnsMisconfigured: false }, false],
  ["DNS misconfigured", { attached: true, providerVerified: true, dnsMisconfigured: true }, false],
] as const;

for (const [name, state, expected] of cases) {
  const actual = providerDomainReadiness(state).readyToActivate;
  if (actual !== expected) throw new Error(`${name}: expected ${expected}, got ${actual}`);
}
console.log("Provider domain readiness tests passed.");
