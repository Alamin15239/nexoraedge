export interface ManualRollbackSite {
  status: string;
  hostingProvider: string;
  providerProjectId: string | null;
}
export interface ManualRollbackTarget {
  id: string;
  status: string;
  hostingProvider: string;
  providerTarget: string | null;
  providerDeploymentId: string | null;
}
export function manualRollbackEligibility(input: {
  site: ManualRollbackSite;
  target: ManualRollbackTarget;
  latestProductionDeploymentId: string | null;
}): string | null {
  const { site, target, latestProductionDeploymentId } = input;
  if (site.status === "SUSPENDED") return "Suspended sites cannot be rolled back.";
  if (site.hostingProvider !== "vercel" || !site.providerProjectId) return "The site is not assigned to an eligible Vercel project.";
  if (target.hostingProvider !== "vercel" || target.status !== "SUCCESS" || target.providerTarget !== "production" || !target.providerDeploymentId) {
    return "Rollback target must be a successful, provider-backed production deployment.";
  }
  if (target.id === latestProductionDeploymentId) return "The latest successful production deployment is already active; choose an older release.";
  return null;
}
