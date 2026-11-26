import { getRuntimeEnv } from "@/lib/runtime-env";
import type { HostingDeploymentAlias, HostingDomain, HostingProvider } from "./contract";


const API_BASE = "https://api.vercel.com";
const REQUEST_TIMEOUT_MS = 15_000;

export class VercelProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
    this.name = "VercelProviderError";
  }
}

export interface VercelProviderConfig {
  token: string;
  teamId: string;
}

export interface VercelProjectInput {
  name: string;
  repo: string;
  framework?: string | null;
  rootDirectory?: string | null;
  buildCommand?: string | null;
  installCommand?: string | null;
}

export interface VercelProject {
  id: string;
  name: string;
  accountId?: string;
  link?: { type?: string; repo?: string; org?: string; repoId?: number };
}

export interface VercelDeployment {
  id: string;
  url: string;
  readyState: string;
  target?: string | null;
  projectId?: string;
  createdAt?: number;
  meta?: Record<string, unknown>;
}

function readConfig(): VercelProviderConfig {
  const token = getRuntimeEnv("VERCEL_TOKEN");
  const teamId = getRuntimeEnv("VERCEL_TEAM_ID");
  if (!token) throw new VercelProviderError("Vercel hosting is not configured: VERCEL_TOKEN is missing");
  if (!teamId) throw new VercelProviderError("Vercel hosting is not configured: VERCEL_TEAM_ID is missing");
  return { token, teamId };
}

function safeErrorMessage(payload: unknown, fallback: string): { message: string; code?: string } {
  if (!payload || typeof payload !== "object") return { message: fallback };
  const error = payload as { error?: { message?: unknown; code?: unknown }; message?: unknown };
  const message = typeof error.error?.message === "string"
    ? error.error.message
    : typeof error.message === "string" ? error.message : fallback;
  const code = typeof error.error?.code === "string" ? error.error.code : undefined;
  return { message: message.slice(0, 300), code };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const config = readConfig();
  const url = new URL(path, API_BASE);
  url.searchParams.set("teamId", config.teamId);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${config.token}`);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new VercelProviderError("Could not reach the Vercel API. Try again shortly.");
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = safeErrorMessage(payload, `Vercel API returned HTTP ${response.status}`);
    if (response.status === 401 || response.status === 403) {
      throw new VercelProviderError("Vercel rejected the configured token or team access. Check token permissions and team scope.", response.status, detail.code);
    }
    throw new VercelProviderError(detail.message, response.status, detail.code);
  }
  return payload as T;
}

/** Validates both the token and its access to Nexora's selected Vercel team. */
export async function verifyVercelConnection(): Promise<{ connected: true; teamId: string; account: string }> {
  const config = readConfig();
  const [user, team] = await Promise.all([
    request<{ user?: { username?: string; email?: string }; username?: string }>("/v2/user"),
    request<{ name?: string; slug?: string; id?: string }>(`/v2/teams/${encodeURIComponent(config.teamId)}`),
  ]);
  const account = user.user?.username ?? user.username ?? user.user?.email ?? "authenticated account";
  if (team.id && team.id !== config.teamId) {
    throw new VercelProviderError("The configured Vercel team did not match the authenticated team.");
  }
  return { connected: true, teamId: config.teamId, account };
}

export async function listVercelProjects(search?: string): Promise<VercelProject[]> {
  const query = new URLSearchParams({ limit: "100" });
  if (search?.trim()) query.set("search", search.trim().slice(0, 100));
  const result = await request<{ projects?: VercelProject[] }>(`/v9/projects?${query.toString()}`);
  return Array.isArray(result.projects) ? result.projects : [];
}

/** Creates a project inside Nexora's Vercel team, linked to a GitHub repository. */
/** Creates an unlinked project. Customer source remains in Nexora's GitHub integration. */
export async function createVercelStandaloneProject(input: {
  name: string;
  framework?: string | null;
  rootDirectory?: string | null;
}): Promise<VercelProject> {
  const name = input.name.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  if (!name) throw new VercelProviderError("A valid Vercel project name is required.");
  const body: Record<string, unknown> = { name };
  if (input.framework) body.framework = input.framework;
  if (input.rootDirectory) body.rootDirectory = input.rootDirectory;
  return request<VercelProject>("/v11/projects", { method: "POST", body: JSON.stringify(body) });
}

export interface VercelStaticFile {
  path: string;
  content: Uint8Array;
}

/**
 * Creates a static deployment from Nexora-built output. Files are sent inline
 * so no Vercel Git integration or customer Vercel account is required.
 * This first safe path intentionally caps payload size; larger uploads use
 * Vercel's separate file-upload endpoint and are added in a later iteration.
 */
export async function createVercelStaticDeployment(input: {
  projectId: string;
  projectName: string;
  files: VercelStaticFile[];
  target?: "production" | "preview";
}): Promise<VercelDeployment> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(input.projectId)) {
    throw new VercelProviderError("Invalid Vercel project identifier.");
  }
  const projectName = input.projectName.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  if (!projectName) throw new VercelProviderError("A valid project name is required.");
  if (!Array.isArray(input.files) || input.files.length === 0 || input.files.length > 100) {
    throw new VercelProviderError("A deployment must contain between 1 and 100 files in this upload mode.");
  }

  let totalBytes = 0;
  const seen = new Set<string>();
  const files = input.files.map(({ path, content }) => {
    const file = path.replace(/^\.\//, "");
    if (!file || file.startsWith("/") || file.includes("\\") || file.split("/").some((part) => !part || part === "." || part === "..") || file.length > 500) {
      throw new VercelProviderError("Deployment contains an unsafe file path.");
    }
    if (seen.has(file)) throw new VercelProviderError("Deployment contains duplicate file paths.");
    seen.add(file);
    if (!(content instanceof Uint8Array)) throw new VercelProviderError("Deployment file content must be binary data.");
    totalBytes += content.byteLength;
    if (totalBytes > 2_500_000) throw new VercelProviderError("This inline deployment is limited to 2.5 MB; use the large-file upload path.");
    let binary = "";
    for (let offset = 0; offset < content.length; offset += 0x8000) {
      binary += String.fromCharCode(...content.subarray(offset, Math.min(offset + 0x8000, content.length)));
    }
    return { file, data: btoa(binary), encoding: "base64" as const };
  });

  const result = await request<VercelDeployment>("/v13/deployments?forceNew=1", {
    method: "POST",
    body: JSON.stringify({
      name: projectName,
      project: input.projectId,
      target: input.target ?? "preview",
      files,
      projectSettings: { framework: null },
    }),
  });
  if (!result.id || !result.url) throw new VercelProviderError("Vercel did not return a deployment identifier and URL.");
  return result;
}


async function uploadVercelFile(path: string, content: Uint8Array): Promise<string> {
  const config = readConfig();
  const digestInput = new Uint8Array(content.byteLength);
  digestInput.set(content);
  const digestBuffer = await crypto.subtle.digest("SHA-1", digestInput.buffer);
  const digest = Array.from(new Uint8Array(digestBuffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const url = new URL("/v2/files", API_BASE);
  url.searchParams.set("teamId", config.teamId);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: "application/json",
        "Content-Type": "application/octet-stream",
        "x-vercel-digest": digest,
        "x-now-digest": digest,
        "x-now-size": String(content.byteLength),
      },
      body: digestInput.buffer,
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new VercelProviderError(`Could not upload deployment file: ${path}`);
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const detail = safeErrorMessage(payload, `Vercel file upload failed (HTTP ${response.status})`);
    if (response.status === 401 || response.status === 403) {
      throw new VercelProviderError("Vercel rejected the configured token or team access.", response.status, detail.code);
    }
    throw new VercelProviderError(detail.message, response.status, detail.code);
  }
  return digest;
}

/**
 * Uploads a complete Nexora static-site snapshot using Vercel's SHA-addressed
 * file API, then creates a deployment referencing those immutable file hashes.
 * The customer repository is never connected to Vercel.
 */
export async function createVercelDeploymentFromFiles(input: {
  projectId: string;
  projectName: string;
  files: VercelStaticFile[];
  target?: "production" | "preview";
}): Promise<VercelDeployment> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(input.projectId)) {
    throw new VercelProviderError("Invalid Vercel project identifier.");
  }
  const projectName = input.projectName.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  if (!projectName) throw new VercelProviderError("A valid project name is required.");
  if (!Array.isArray(input.files) || input.files.length === 0 || input.files.length > 400) {
    throw new VercelProviderError("A deployment must contain between 1 and 400 files.");
  }

  let totalBytes = 0;
  const seen = new Set<string>();
  const safeFiles = input.files.map(({ path, content }) => {
    const file = path.replace(/^\.\//, "");
    if (!file || file.startsWith("/") || file.includes("\\") || file.split("/").some((part) => !part || part === "." || part === "..") || file.length > 500) {
      throw new VercelProviderError("Deployment contains an unsafe file path.");
    }
    if (seen.has(file)) throw new VercelProviderError("Deployment contains duplicate file paths.");
    seen.add(file);
    if (!(content instanceof Uint8Array)) throw new VercelProviderError("Deployment file content must be binary data.");
    if (content.byteLength > 100 * 1024) throw new VercelProviderError("A deployment file exceeds Nexora's 100 KB per-file limit.");
    totalBytes += content.byteLength;
    if (totalBytes > 6 * 1024 * 1024) throw new VercelProviderError("Deployment exceeds Nexora's 6 MB site limit.");
    return { file, content };
  });

  const uploaded: Array<{ file: string; sha: string; size: number }> = new Array(safeFiles.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, safeFiles.length) }, async () => {
    while (cursor < safeFiles.length) {
      const index = cursor++;
      const item = safeFiles[index];
      const sha = await uploadVercelFile(item.file, item.content);
      uploaded[index] = { file: item.file, sha, size: item.content.byteLength };
    }
  });
  await Promise.all(workers);

  const result = await request<VercelDeployment>("/v13/deployments?forceNew=1&skipAutoDetectionConfirmation=1", {
    method: "POST",
    body: JSON.stringify({
      name: projectName,
      project: input.projectId,
      target: input.target ?? "preview",
      files: uploaded,
      projectSettings: { framework: null },
    }),
  });
  if (!result.id || !result.url) throw new VercelProviderError("Vercel did not return a deployment identifier and URL.");
  return result;
}

export async function createVercelProject(input: VercelProjectInput): Promise<VercelProject> {
  const name = input.name.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  const repo = input.repo.trim();
  if (!/^[a-zA-Z0-9_.-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/.test(repo)) {
    throw new VercelProviderError("GitHub repository must be supplied as owner/repository.");
  }
  if (name.length < 1) throw new VercelProviderError("A valid Vercel project name is required.");

  const body: Record<string, unknown> = {
    name,
    gitRepository: { type: "github", repo },
    skipGitConnectDuringLink: false,
  };
  if (input.framework) body.framework = input.framework;
  if (input.rootDirectory) body.rootDirectory = input.rootDirectory;
  if (input.buildCommand !== undefined) body.buildCommand = input.buildCommand;
  if (input.installCommand !== undefined) body.installCommand = input.installCommand;

  return request<VercelProject>("/v11/projects", { method: "POST", body: JSON.stringify(body) });
}

export async function getVercelDeployment(deploymentIdOrUrl: string): Promise<VercelDeployment> {
  if (!/^[a-zA-Z0-9_-]{8,}$/.test(deploymentIdOrUrl) && !/^https:\/\/[a-z0-9.-]+\.vercel\.app$/i.test(deploymentIdOrUrl)) {
    throw new VercelProviderError("Invalid Vercel deployment identifier.");
  }
  return request<VercelDeployment>(`/v13/deployments/${encodeURIComponent(deploymentIdOrUrl)}`);
}

/** Read the aliases currently assigned to a deployment; this is read-only. */
export async function listVercelDeploymentAliases(deploymentId: string): Promise<HostingDeploymentAlias[]> {
  if (!/^dpl_[a-zA-Z0-9]+$/.test(deploymentId)) {
    throw new VercelProviderError("Invalid deployment identifier for alias inspection.");
  }
  const result = await request<{ aliases?: Array<{ alias?: string }> }>(
    `/v2/deployments/${encodeURIComponent(deploymentId)}/aliases`
  );
  return Array.isArray(result.aliases)
    ? result.aliases.filter((item): item is { alias: string } => typeof item.alias === "string").map((item) => ({ alias: item.alias }))
    : [];
}

/** Promote a health-checked staged deployment to the project production domains. */
export async function promoteVercelDeployment(projectId: string, deploymentId: string): Promise<void> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId) || !/^dpl_[a-zA-Z0-9]+$/.test(deploymentId)) {
    throw new VercelProviderError("Invalid project or deployment identifier for promotion.");
  }
  await request<unknown>("/v10/projects/" + encodeURIComponent(projectId) + "/promote/" + encodeURIComponent(deploymentId), { method: "POST" });
}

/** Restore production traffic to a previously successful production deployment. */
export async function rollbackVercelDeployment(projectId: string, deploymentId: string, description?: string): Promise<void> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId) || !/^dpl_[a-zA-Z0-9]+$/.test(deploymentId)) {
    throw new VercelProviderError("Invalid project or deployment identifier for rollback.");
  }
  const query = new URLSearchParams();
  if (description?.trim()) query.set("description", description.trim().slice(0, 200));
  const suffix = query.size ? "?" + query.toString() : "";
  await request<unknown>("/v1/projects/" + encodeURIComponent(projectId) + "/rollback/" + encodeURIComponent(deploymentId) + suffix, { method: "POST" });
}
export async function addVercelProjectDomain(projectId: string, domain: string): Promise<HostingDomain> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId)) throw new VercelProviderError("Invalid Vercel project identifier.");
  const hostname = domain.trim().toLowerCase().replace(/\.$/, "");
  if (hostname.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)) {
    throw new VercelProviderError("Enter a valid domain name.");
  }
  return request<HostingDomain>(`/v9/projects/${encodeURIComponent(projectId)}/domains`, {
    method: "POST",
    body: JSON.stringify({ name: hostname }),
  });
}

/** Detach a domain from a project without changing its DNS records. */
export async function removeVercelProjectDomain(projectId: string, domain: string): Promise<void> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId)) throw new VercelProviderError("Invalid Vercel project identifier.");
  const hostname = domain.trim().toLowerCase().replace(/\.$/, "");
  if (hostname.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)) {
    throw new VercelProviderError("Enter a valid domain name.");
  }
  await request<unknown>("/v9/projects/" + encodeURIComponent(projectId) + "/domains/" + encodeURIComponent(hostname), { method: "DELETE" });
}
/** Read the full project-domain record, including ownership verification challenges. */
export async function getVercelProjectDomain(projectId: string, domain: string): Promise<HostingDomain> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId)) throw new VercelProviderError("Invalid Vercel project identifier.");
  const hostname = domain.trim().toLowerCase().replace(/\.$/, "");
  if (hostname.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)) throw new VercelProviderError("Enter a valid domain name.");
  return request<HostingDomain>("/v9/projects/" + encodeURIComponent(projectId) + "/domains/" + encodeURIComponent(hostname));
}

/** Ask Vercel to re-check a project domain after DNS changes. */
export async function verifyVercelProjectDomain(projectId: string, domain: string): Promise<void> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId)) throw new VercelProviderError("Invalid Vercel project identifier.");
  const hostname = domain.trim().toLowerCase().replace(/\.$/, "");
  if (hostname.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)) throw new VercelProviderError("Enter a valid domain name.");
  await request<unknown>("/v9/projects/" + encodeURIComponent(projectId) + "/domains/" + encodeURIComponent(hostname) + "/verify", { method: "POST" });
}
export async function listVercelProjectDomains(projectId: string): Promise<HostingDomain[]> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId)) throw new VercelProviderError("Invalid Vercel project identifier.");
  const result = await request<{ domains?: HostingDomain[] }>(
    `/v9/projects/${encodeURIComponent(projectId)}/domains`
  );
  return Array.isArray(result.domains) ? result.domains : [];
}

export async function setVercelProjectEnv(input: {
  projectId: string;
  key: string;
  value: string;
  target: Array<"production" | "preview" | "development">;
  type?: "encrypted" | "sensitive" | "plain";
}): Promise<{ id: string; key: string }> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(input.projectId)) throw new VercelProviderError("Invalid Vercel project identifier.");
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(input.key) || input.key.startsWith("VERCEL_")) {
    throw new VercelProviderError("Invalid or reserved environment variable name.");
  }
  if (!input.value || input.value.length > 64_000 || input.value.includes("\0")) {
    throw new VercelProviderError("Environment variable value is empty or too large.");
  }
  if (!input.target.length || input.target.some((v) => !["production", "preview", "development"].includes(v))) {
    throw new VercelProviderError("At least one valid deployment environment is required.");
  }
  const result = await request<{ created?: Array<{ id: string; key: string }> }>("/v10/projects/" + encodeURIComponent(input.projectId) + "/env", {
    method: "POST",
    body: JSON.stringify({
      key: input.key,
      value: input.value,
      type: input.type ?? "encrypted",
      target: input.target,
    }),
  });
  const created = result.created?.[0];
  if (!created) throw new VercelProviderError("Vercel did not confirm the environment variable creation.");
  return { id: created.id, key: created.key };
}

/** Provider-neutral entry point. Customer workflows depend on this contract, not Vercel APIs. */
export const vercelHostingProvider: HostingProvider = {
  id: "vercel",
  verifyConnection: verifyVercelConnection,
  createProject: createVercelStandaloneProject,
  getDeployment: getVercelDeployment,\n  listDeploymentAliases: listVercelDeploymentAliases,
  promoteDeployment: promoteVercelDeployment,
  rollbackDeployment: rollbackVercelDeployment,
  deployStaticFiles: createVercelDeploymentFromFiles,
  addDomain: addVercelProjectDomain,
  removeDomain: removeVercelProjectDomain,
  listDomains: listVercelProjectDomains,
};
