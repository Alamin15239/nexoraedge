import { providerActivationReadiness } from "../src/lib/providers/activation-readiness";
import { providerDomainReadiness } from "../src/lib/providers/domain-readiness";

const readyDomain = providerDomainReadiness({ attached: true, providerVerified: true, dnsMisconfigured: false });
const blockedDomain = providerDomainReadiness({ attached: true, providerVerified: false, dnsMisconfigured: false });

const cases = [
  ["healthy preview and verified domain", true, readyDomain, true],
  ["unhealthy preview blocks activation", false, readyDomain, false],
  ["unverified domain blocks activation", true, blockedDomain, false],
  ["both checks failing blocks activation", false, blockedDomain, false],
] as const;

for (const [name, previewHealthy, domain, expected] of cases) {
  const actual = providerActivationReadiness(previewHealthy, domain);
  if (actual.readyToActivate !== expected) throw new Error(`${name}: expected ${expected}, got ${actual.readyToActivate}`);
  if (!expected && actual.reasons.length === 0) throw new Error(`${name}: missing blocking reason`);
}
console.log("Provider activation readiness tests passed.");
