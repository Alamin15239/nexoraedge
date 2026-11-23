import type { VercelDeployment, VercelProject, VercelStaticFile } from "./vercel";

/** Stable Nexora-facing contract shared by current and future hosting providers. */
export interface HostingProvider {
  readonly id: string;
  verifyConnection(): Promise<{ connected: true; account: string; teamId?: string }>;
  createProject(input: { name: string; framework?: string | null; rootDirectory?: string | null }): Promise<VercelProject>;
  getDeployment(deploymentIdOrUrl: string): Promise<VercelDeployment>;
  deployStaticFiles(input: {
    projectId: string;
    projectName: string;
    files: VercelStaticFile[];
    target?: "production" | "preview";
  }): Promise<VercelDeployment>;
  addDomain(projectId: string, domain: string): Promise<{ name: string; verified?: boolean }>;
  listDomains(projectId: string): Promise<Array<{ name: string; verified?: boolean }>>;
}

/** Explicit opt-in prevents an unconfigured or unsupported provider being selected accidentally. */
export function selectHostingProvider<T extends HostingProvider>(
  providers: readonly T[],
  providerId: string,
): T {
  const provider = providers.find((candidate) => candidate.id === providerId);
  if (!provider) throw new Error(`Hosting provider "${providerId}" is not configured.`);
  return provider;
}
