/** Provider-neutral data shapes. No vendor SDK or API types cross this boundary. */
export interface HostingProject {
  id: string;
  name: string;
}

export interface HostingDeployment {
  id: string;
  url: string;
  readyState: string;
  target?: string | null;
  projectId?: string;
  createdAt?: number;
  meta?: Record<string, unknown>;
}

export interface HostingStaticFile {
  path: string;
  content: Uint8Array;
}

export interface HostingDeploymentAlias {\n  alias: string;\n}\n\nexport interface HostingDomain {
  name: string;
  verified?: boolean;
  verification?: Array<{ type: string; domain: string; value: string; reason?: string }>;
}

/** Stable Nexora-facing contract shared by current and future hosting providers. */
export interface HostingProvider {
  readonly id: string;
  verifyConnection(): Promise<{ connected: true; account: string; teamId?: string }>;
  createProject(input: { name: string; framework?: string | null; rootDirectory?: string | null }): Promise<HostingProject>;
  getDeployment(deploymentIdOrUrl: string): Promise<HostingDeployment>;\n  listDeploymentAliases(deploymentId: string): Promise<HostingDeploymentAlias[]>;
  promoteDeployment(projectId: string, deploymentId: string): Promise<void>;
  rollbackDeployment(projectId: string, deploymentId: string, description?: string): Promise<void>;
  deployStaticFiles(input: {
    projectId: string;
    projectName: string;
    files: HostingStaticFile[];
    target?: "production" | "preview";
  }): Promise<HostingDeployment>;
  addDomain(projectId: string, domain: string): Promise<HostingDomain>;
  removeDomain(projectId: string, domain: string): Promise<void>;
  listDomains(projectId: string): Promise<HostingDomain[]>;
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
