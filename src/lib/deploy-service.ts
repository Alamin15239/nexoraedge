/* Deployment orchestration: validates the request, creates the Site/Deployment
   rows, and starts the deployment pipeline after the request is accepted. */

import type { PrismaClient } from "@prisma/client";
import { SiteError, slugifySubdomain, isValidSubdomain, subdomainProblem } from "@/lib/sites";
import { getUserToken, GhError, listBranches } from "@/lib/github";
import { runDeployment } from "@/lib/deploy-pipeline";
import { getHostingProvider } from "@/lib/providers/registry";
import { getActiveHostingEntitlement, HostingEntitlementError } from "@/lib/hosting-entitlements";

export const ACTIVE_STATUSES = new Set(["QUEUED", "BUILDING", "DEPLOYING"]);
export const TERMINAL_STATUSES = new Set(["SUCCESS", "FAILED", "CANCELED"]);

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
    fileCount: number;
    totalSize: number;
    warnings: string;
    createdAt: Date;
    updatedAt: Date;
    finishedAt: Date | null;
    hostingProvider: string;
    providerDeploymentUrl: string | null;
    providerStatus: string | null;
    providerTarget: string | null;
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
    fileCount: d.fileCount,
    totalSize: d.totalSize,
    warnings: d.warnings ? d.warnings.split("\n").filter(Boolean) : [],
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    finishedAt: d.finishedAt?.toISOString() ?? null,
    hostingProvider: d.hostingProvider,
    providerDeploymentUrl: d.providerDeploymentUrl,
    providerStatus: d.providerStatus,
    providerTarget: d.providerTarget,
    siteSubdomain: sub,
    siteName: d.site?.name ?? null,
    url: d.status === "SUCCESS" ? (d.providerDeploymentUrl ?? (sub ? `/s/${sub}` : null)) : null,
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

  // Every deployment (including redeploys) requires a currently active hosting line item.
  let entitlement;
  try {
    entitlement = await getActiveHostingEntitlement(db, input.userId);
  } catch (error) {
    if (error instanceof HostingEntitlementError) throw new SiteError(error.message);
    throw error;
  }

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
  let hostingProvider = "nexora-static";
  if (siteId) {
    const site = await db.site.findFirst({ where: { id: siteId, userId: input.userId }, select: { subdomain: true, hostingProvider: true, providerProjectId: true } });
    if (!site) throw new SiteError("Site not found");
    subdomain = site.subdomain;
    hostingProvider = site.hostingProvider;
    if (hostingProvider !== "nexora-static") {
      try { getHostingProvider(hostingProvider); } catch { throw new SiteError("This site's hosting provider is not enabled for customer deployments."); }
      if (!site.providerProjectId) throw new SiteError("The site's hosting provider project has not been provisioned.");
    }
  } else {
    subdomain = slugifySubdomain(input.subdomain || repo);
    if (!isValidSubdomain(subdomain)) {
      throw new SiteError("Subdomain must be 3-30 characters: letters, numbers, hyphens");
    }
    const reserved = subdomainProblem(subdomain);
    if (reserved) throw new SiteError(reserved);
    const clash = await db.site.findUnique({ where: { subdomain }, select: { id: true } });
    if (clash) throw new SiteError(`Subdomain "${subdomain}" is already in use — pick another one`);
    // Serialize per-account quota checks so concurrent requests cannot exceed the plan limit.
    const created = await db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", input.userId);
      const count = await tx.site.count({ where: { userId: input.userId } });
      if (count >= entitlement.maxSites) {
        throw new SiteError(`Your ${entitlement.plan} plan allows up to ${entitlement.maxSites} website(s).`);
      }
      return tx.site.create({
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
      hostingProvider,
    },
    select: { id: true, status: true },
  });
  await db.deploymentLog.create({
    data: { deploymentId: deployment.id, level: "info", message: `Queued — waiting for a NexoraEdge build runner…` },
  });

  // Kick off the pipeline detached — it logs its own progress and failures
  // to deploymentLog (survives server restarts via the deployment row).
  void runDeployment(db, { deploymentId: deployment.id, siteId, owner, repo, branch, token }).catch(() => undefined);

  return deployment;
}
