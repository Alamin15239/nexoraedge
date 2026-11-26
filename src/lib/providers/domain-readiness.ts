export interface ProviderDomainReadinessState {
  attached: boolean;
  providerVerified: boolean;
  dnsMisconfigured: boolean;
  tlsHealthy: boolean;
}

export interface ProviderDomainReadiness {
  readyToActivate: boolean;
  reasons: string[];
}

/** A read-only gate: readiness never changes routing or domain state. */
export function providerDomainReadiness(
  state: ProviderDomainReadinessState
): ProviderDomainReadiness {
  const reasons: string[] = [];
  if (!state.attached) reasons.push("Domain is not attached to the provider project.");
  if (!state.providerVerified) reasons.push("Provider ownership or domain verification is still pending.");
  if (state.dnsMisconfigured) reasons.push("Provider reports that DNS is not configured correctly.");
  if (!state.tlsHealthy) reasons.push("Custom-domain HTTPS certificate or endpoint is not healthy yet.");
  return { readyToActivate: reasons.length === 0, reasons };
}
