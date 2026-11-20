/* Deployment orchestration: validates the request, creates the Site/Deployment
   rows, and starts the pipeline inside the Cloudflare request's waitUntil()
   so it keeps running after the HTTP response returns. */

import type { PrismaClient } from "@prisma/client";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { SiteError, slugifySubdomain, isValidSubdomain, subdomainProblem } from "@/lib/sites";
import { getUserToken, GhError, listBranches } from "@/lib/github";
import { runDeployment } from "@/lib/deploy-pipeline";

export const ACTIVE_STATUSES = new Set(["QUEUED", "BUILDING", "DEPLOYING"]);
export const TERMINAL_STATUSES = new Set(["SUCCESS", "IMAGE_READY", "FAILED", "CANCELED"]);

export interface CreateDeploymentInput {
  userId: string;
  owner: string;
  repo: string;
  branch?: string;
  subdomain?: string;
  siteId?: string;
}

export interface DeploymentRowMinimal {
  id: string;
  status: string;
}

/** Serialize a Deployment row (with its Site relation) for the client. */
export function toDeploymentItem(
  d: {
    id: string;
    siteId: string;
    owner: string;
    repo: string;
    repoUrl: string;
    branch: string;
    commitSha: string | null;
    commitMessage: string | null;
    status: string;
    error: string | null;
    imageRef: string | null;
    imageDigest: string | null;
    fileCount: number;
    totalSize: number;
    warnings: string;
    createdAt: Date;
    updatedAt: Date;
    finishedAt: Date | null;
    site?: { subdomain: string; name: string } | null;
  }
): import("@/lib/types").DeploymentItem {
  const sub = d.site?.subdomain ?? null;
  return {
    id: d.id,
    siteId: d.siteId,
    owner: d.owner,
    repo: d.repo,
    repoUrl: d.repoUrl,
    branch: d.branch,
    commitSha: d.commitSha,
    commitMessage: d.commitMessage,
    status: d.status as import("@/lib/types").DeploymentStatusValue,
    error: d.error,
    imageRef: d.imageRef,
    imageDigest: d.imageDigest,
    fileCount: d.fileCount,
    totalSize: d.totalSize,
    warnings: d.warnings ? d.warnings.split("\n").filter(Boolean) : [],
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    finishedAt: d.finishedAt?.toISOString() ?? null,
    siteSubdomain: sub,
    siteName: d.site?.name ?? null,
    url: sub && (d.status === "SUCCESS" || d.status === "LIVE") ? `/s/${sub}` : null,
  };
}

/** Resolve the GitHub token for a user, or null. */
export async function tokenFor(db: PrismaClient, userId: string): Promise<string | null> {
  try {
    return await getUserToken(db, userId);
  } catch {
    return null;
  }
}

/**
 * Create (or reuse) the site + deployment rows and start the pipeline.
 * Throws SiteError with a user-friendly message for validation failures.
 */
export async function createDeployment(
  db: PrismaClient,
  input: CreateDeploymentInput
): Promise<DeploymentRowMinimal> {
  const { owner, repo } = input;

  // One active deployment per site at a time.
  if (input.siteId) {
    const running = await db.deployment.findFirst({
      where: { siteId: input.siteId, status: { in: [...ACTIVE_STATUSES] } },
      select: { id: true },
    });
    if (running) {
      throw new SiteError("This site already has a deployment in progress — wait for it to finish or cancel it");
    }
  }

  // Validate the branch actually exists before queueing (fast, real failure).
  const token = await tokenFor(db, input.userId);
  let branch = input.branch?.trim() || "";
  try {
    const branches = await listBranches(owner, repo, token);
    if (branches.length === 0) {
      throw new SiteError("Repository has no branches (empty repository?) — nothing to deploy");
    }
    if (branch) {
      if (!branches.includes(branch)) {
        throw new SiteError(`Branch "${branch}" not found in ${owner}/${repo} — available: ${branches.slice(0, 5).join(", ")}`);
      }
    } else {
      branch = branches.includes("main") ? "main" : branches[0];
    }
  } catch (error) {
    if (error instanceof SiteError) throw error;
    if (error instanceof GhError) throw new SiteError(error.message);
    throw new SiteError("Could not verify the repository on GitHub — is the name correct?");
  }

  // Subdomain handling: reuse the existing site or claim a new slug.
  let siteId = input.siteId ?? null;
  let subdomain = "";
  if (siteId) {
    const site = await db.site.findFirst({ where: { id: siteId, userId: input.userId }, select: { subdomain: true } });
    if (!site) throw new SiteError("Site not found");
    subdomain = site.subdomain;
  } else {
    subdomain = slugifySubdomain(input.subdomain || repo);
    if (!isValidSubdomain(subdomain)) {
      throw new SiteError("Subdomain must be 3-30 characters: letters, numbers, hyphens");
    }
    const reserved = subdomainProblem(subdomain);
    if (reserved) throw new SiteError(reserved);
    const clash = await db.site.findUnique({ where: { subdomain }, select: { id: true } });
    if (clash) throw new SiteError(`Subdomain "${subdomain}" is already in use — pick another one`);
    const count = await db.site.count({ where: { userId: input.userId } });
    if (count >= 20) throw new SiteError("Site limit reached (20 sites per account)");
    const created = await db.site.create({
      data: {
        userId: input.userId,
        subdomain,
        name: repo,
        repoUrl: `https://github.com/${owner}/${repo}`,
        branch,
        status: "BUILDING",
      },
      select: { id: true },
    });
    siteId = created.id;
  }

  const deployment = await db.deployment.create({
    data: {
      userId: input.userId,
      siteId,
      owner,
      repo,
      repoUrl: `https://github.com/${owner}/${repo}`,
      branch,
      status: "QUEUED",
    },
    select: { id: true, status: true },
  });
  await db.deploymentLog.create({
    data: { deploymentId: deployment.id, level: "info", message: `Queued — waiting for a NexoraEdge build runner…` },
  });

  // Kick off the pipeline so it keeps running after this response returns.
  try {
    const { ctx } = getCloudflareContext();
    ctx.waitUntil(runDeployment(db, { deploymentId: deployment.id, siteId, owner, repo, branch, token }));
  } catch {
    // Local dev / no Cloudflare context: run detached (best effort).
    void runDeployment(db, { deploymentId: deployment.id, siteId, owner, repo, branch, token }).catch(() => undefined);
  }

  return deployment;
}
