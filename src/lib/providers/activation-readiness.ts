import type { ProviderDomainReadiness } from "./domain-readiness";

export interface ProviderActivationReadiness {
  readyToActivate: boolean;
  reasons: string[];
}

/** Activation requires both a healthy immutable preview and a verified live domain. */
export function providerActivationReadiness(
  previewHealthy: boolean,
  domain: ProviderDomainReadiness
): ProviderActivationReadiness {
  const reasons = [...domain.reasons];
  if (!previewHealthy) reasons.unshift("The provider preview has not passed its HTTPS smoke test.");
  return { readyToActivate: previewHealthy && domain.readyToActivate, reasons };
}
