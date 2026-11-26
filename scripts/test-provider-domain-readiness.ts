import { providerDomainReadiness } from "../src/lib/providers/domain-readiness";

const cases = [
  ["fully configured with healthy HTTPS", { attached: true, providerVerified: true, dnsMisconfigured: false, tlsHealthy: true }, true],
  ["not attached", { attached: false, providerVerified: false, dnsMisconfigured: true, tlsHealthy: false }, false],
  ["provider verification pending", { attached: true, providerVerified: false, dnsMisconfigured: false, tlsHealthy: true }, false],
  ["DNS misconfigured", { attached: true, providerVerified: true, dnsMisconfigured: true, tlsHealthy: true }, false],
  ["TLS certificate or endpoint pending", { attached: true, providerVerified: true, dnsMisconfigured: false, tlsHealthy: false }, false],
] as const;

for (const [name, state, expected] of cases) {
  const actual = providerDomainReadiness(state).readyToActivate;
  if (actual !== expected) throw new Error(`${name}: expected ${expected}, got ${actual}`);
}
console.log("Provider domain readiness and TLS tests passed.");
