import { providerActivationReadiness } from "../src/lib/providers/activation-readiness";
import { providerDomainReadiness } from "../src/lib/providers/domain-readiness";

const readyDomain = providerDomainReadiness({ attached: true, providerVerified: true, dnsMisconfigured: false });

const cases = [
  {
    name: "healthy preview and verified, correctly configured domain",
    previewHealthy: true,
    domain: readyDomain,
    expectedReady: true,
    expectedReasons: [],
  },
  {
    name: "unhealthy preview blocks activation",
    previewHealthy: false,
    domain: readyDomain,
    expectedReady: false,
    expectedReasons: ["The provider preview has not passed its HTTPS smoke test."],
  },
  {
    name: "domain not attached blocks activation",
    previewHealthy: true,
    domain: providerDomainReadiness({ attached: false, providerVerified: true, dnsMisconfigured: false }),
    expectedReady: false,
    expectedReasons: ["Domain is not attached to the provider project."],
  },
  {
    name: "unverified domain blocks activation",
    previewHealthy: true,
    domain: providerDomainReadiness({ attached: true, providerVerified: false, dnsMisconfigured: false }),
    expectedReady: false,
    expectedReasons: ["Provider ownership or domain verification is still pending."],
  },
  {
    name: "misconfigured DNS blocks activation",
    previewHealthy: true,
    domain: providerDomainReadiness({ attached: true, providerVerified: true, dnsMisconfigured: true }),
    expectedReady: false,
    expectedReasons: ["Provider reports that DNS is not configured correctly."],
  },
  {
    name: "all domain checks and preview must pass",
    previewHealthy: false,
    domain: providerDomainReadiness({ attached: false, providerVerified: false, dnsMisconfigured: true }),
    expectedReady: false,
    expectedReasons: [
      "The provider preview has not passed its HTTPS smoke test.",
      "Domain is not attached to the provider project.",
      "Provider ownership or domain verification is still pending.",
      "Provider reports that DNS is not configured correctly.",
    ],
  },
] as const;

for (const testCase of cases) {
  const actual = providerActivationReadiness(testCase.previewHealthy, testCase.domain);
  if (actual.readyToActivate !== testCase.expectedReady) {
    throw new Error(`${testCase.name}: expected ready=${testCase.expectedReady}, got ${actual.readyToActivate}`);
  }
  if (JSON.stringify(actual.reasons) !== JSON.stringify(testCase.expectedReasons)) {
    throw new Error(`${testCase.name}: unexpected blocking reasons: ${JSON.stringify(actual.reasons)}`);
  }
}

console.log(`Provider activation readiness tests passed (${cases.length} cases).`);
