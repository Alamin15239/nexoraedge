export interface ProviderDomainPreparationState {
  hostingProvider: string;
  providerProjectId: string | null;
  domainSiteId: string | null;
  domainStatus: string | null;
}

/** Pure safety gate: preparation is permitted only for an owned, verified domain
 * on a still-Nexora-served site with an existing provider project. */
export function providerDomainPreparationProblem(
  state: ProviderDomainPreparationState,
  siteId: string,
): string | null {
  if (!state.domainSiteId || state.domainSiteId !== siteId) {
    return "Add and verify this domain on the Nexora site before provider preparation";
  }
  if (state.hostingProvider !== "nexora-static") {
    return "Provider-domain preparation is only allowed before provider activation";
  }
  if (!state.providerProjectId) {
    return "Provision the provider project before attaching a domain";
  }
  if (state.domainStatus !== "VERIFIED" && state.domainStatus !== "ACTIVE") {
    return "Verify the domain's existing Nexora DNS ownership before provider preparation";
  }
  return null;
}
