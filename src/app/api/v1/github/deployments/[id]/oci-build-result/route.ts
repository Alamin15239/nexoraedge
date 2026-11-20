/* Public OIDC-verified callback for OCI container builds.

   The NexoraEdge OCI workflow (nexora-oci-build.yml, dispatched by
   startOciBuild) authenticates as its own job via GitHub's OIDC token and
   POSTs {imageRef, imageDigest} here. We bind the token to the exact
   deployment (repository + commit + workflow file) before recording the
   image and flipping the deployment to IMAGE_READY.

   Public route by design: GitHub Actions is the caller, and authentication
   is the OIDC token itself — there is no session cookie. */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { verifyGitHubOidc, OidcError } from "@/lib/oidc";
import { OCI_AUDIENCE, OCI_CALLBACK_MARKER, OCI_WORKFLOW_PATH } from "@/lib/oci-build";
import { deployLog, type RemoteCtx } from "@/lib/remote-build-context";
import { provisionSiteRuntime } from "@/lib/fargate";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export const dynamic = "force-dynamic";

const resultSchema = z.object({
  // e.g. "ghcr.io/owner/repo-image" (lowercase, owner namespace)
  imageRef: z.string().trim().min(1).max(300),
  // The workflow reports "ghcr.io/owner/image@sha256:..." — the digest part
  // is extracted and validated below.
  imageDigest: z.string().trim().min(1).max(400),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = getDb();
  await ensureSitesSchema(db);
  const logCtx: RemoteCtx = { db, deploymentId: id };

  const deployment = await db.deployment.findUnique({ where: { id } });
  if (!deployment) return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
  if (deployment.status !== "BUILDING") {
    return NextResponse.json({ error: `Deployment is not building (status: ${deployment.status})` }, { status: 409 });
  }

  // Replay protection: only deployments we actually dispatched (and that
  // pinned a commit) may be finalized through this endpoint.
  const marker = await db.deploymentLog.findFirst({
    where: { deploymentId: id, message: { startsWith: OCI_CALLBACK_MARKER } },
    orderBy: { id: "desc" },
  });
  if (!marker || !deployment.commitSha) {
    return NextResponse.json({ error: "No OCI build was dispatched for this deployment" }, { status: 409 });
  }

  let imageRef: string;
  let digestPart: string;
  let runId = "";
  try {
    // 1. OIDC verification — signature, issuer, audience, repository, commit
    //    and workflow file are all bound to this deployment.
    const claims = await verifyGitHubOidc(req.headers.get("authorization"), {
      audience: OCI_AUDIENCE,
      repository: `${deployment.owner}/${deployment.repo}`,
      commitSha: deployment.commitSha,
      workflow: OCI_WORKFLOW_PATH.split("/").pop() ?? "nexora-oci-build.yml",
    });
    runId = claims.run_id;

    // 2. Payload validation.
    const body = await req.json().catch(() => null);
    const parsed = resultSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid callback payload" },
        { status: 400 }
      );
    }

    // Anti image-swap: the image must live in the deployment owner's GHCR
    // namespace (GHCR paths are lowercase).
    const ownerLc = deployment.owner.toLowerCase();
    imageRef = parsed.data.imageRef.toLowerCase();
    if (!imageRef.startsWith(`ghcr.io/${ownerLc}/`)) {
      return NextResponse.json(
        { error: "Image reference is outside the repository owner's GHCR namespace" },
        { status: 400 }
      );
    }

    const rawDigest = parsed.data.imageDigest;
    digestPart = rawDigest.includes("@") ? rawDigest.slice(rawDigest.lastIndexOf("@") + 1) : rawDigest;
    if (!/^sha256:[0-9a-f]{64}$/.test(digestPart)) {
      return NextResponse.json({ error: "Invalid image digest" }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof OidcError) {
      // Log the reason (safe text), never any token material.
      await deployLog(logCtx, "error", `Rejected OCI build callback: ${error.message}`);
      return NextResponse.json({ error: "OIDC verification failed" }, { status: 401 });
    }
    throw error;
  }

  // 3. Finalize: record the image, then provision the Fargate runtime (phase 2).
  await deployLog(logCtx, "step", `Verified OCI build callback from GitHub Actions (run ${runId || "?"})`);
  await deployLog(logCtx, "info", `Container image built and pushed: ${imageRef}@${digestPart}`);

  await db.deployment.update({
    where: { id },
    data: { status: "IMAGE_READY", imageRef, imageDigest: `${imageRef}@${digestPart}`, finishedAt: new Date() },
  });
  await db.site
    .update({ where: { id: deployment.siteId }, data: { status: "IMAGE_READY", lastError: null } })
    .catch(() => undefined);

  // 4. Provision on AWS Fargate (scale-to-zero): SSM auth, task definition,
  //    target group + ALB rule → deployment LIVE, site parked at STOPPED.
  //    waitUntil keeps the HTTP response fast; failures land in the log.
  try {
    const { ctx: cfCtx } = getCloudflareContext();
    cfCtx.waitUntil(provisionSiteRuntime(db, id, deployment.siteId, deployment.userId));
  } catch {
    // no Cloudflare context (local dev) — run detached, best effort
    void provisionSiteRuntime(db, id, deployment.siteId, deployment.userId).catch(() => undefined);
  }

  return NextResponse.json({ ok: true, status: "IMAGE_READY" });
}
