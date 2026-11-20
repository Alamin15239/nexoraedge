/* NexoraEdge OCI builds — container-image deployments for full-stack repos.

   Static hosting cannot serve apps that need a Node server, a database or
   WebSockets. When a repo ships a Dockerfile, the pipeline hands it to this
   module instead of failing it:

   1. startOciBuild() commits the managed OCI workflow into the user's repo
      (contents API; token needs repo + workflow scopes) and dispatches it.
      The workflow builds the image, pushes it to GHCR and reports the result
      back to /api/v1/.../oci-build-result with a GitHub OIDC token.
   2. The callback route (public, OIDC-verified via oidc.ts) persists the
      image reference/digest and flips the deployment to IMAGE_READY.
   3. advanceOciBuild() is the poll-driven watchdog: status endpoints call it
      on every poll; if no verified callback arrives within 30 minutes the
      deployment fails honestly (the workflow itself times out at 25).

   NOTE: images are built and recorded in this phase — actually running them
   (a container runtime + proxy) is a later feature. IMAGE_READY is honest:
   the dashboard says the image is ready, not that the app is served. */

import type { PrismaClient } from "@prisma/client";
import { dispatchWorkflow, getFileContents, getRunJobs, listWorkflowRunsForSha, putFileContents } from "@/lib/github";
import { ENV_PATH, envScript } from "@/lib/remote-build";
import { deployLog, type RemoteCtx } from "@/lib/remote-build-context";
import { getRuntimeEnv } from "@/lib/runtime-env";

export const OCI_WORKFLOW_PATH = ".github/workflows/nexora-oci-build.yml";
export const OCI_AUDIENCE = "nexoraedge-oci-callback";
export const OCI_CALLBACK_MARKER = "[oci] dispatched";
export const OCI_TIMEOUT_MS = 30 * 60 * 1000;
const PROGRESS_LOG_EVERY_MS = 60 * 1000;
const MAX_ENV_JSON_BYTES = 6000;

/** The callback endpoint the workflow POSTs its result to. */
export const OCI_CALLBACK_PATH = (deploymentId: string) =>
  `/api/v1/github/deployments/${deploymentId}/oci-build-result`;

/* ---------- files committed to the user's repo ---------- */

export function ociWorkflowYaml(): string {
  return `# Managed by NexoraEdge — builds this repository as a container image,
# pushes it to GHCR and reports the digest back to NexoraEdge with a signed
# OIDC callback. Do not edit by hand; NexoraEdge updates it on each deploy.
name: NexoraEdge OCI Build
on:
  workflow_dispatch:
    inputs:
      deployment_id:
        description: "NexoraEdge deployment id"
        required: true
      commit_sha:
        description: "Exact immutable commit selected by NexoraEdge"
        required: true
      nexora_api:
        description: "NexoraEdge API base URL"
        required: true
      oidc_audience:
        description: "NexoraEdge GitHub OIDC audience"
        required: true
      image_name:
        description: "Lowercase GHCR image name"
        required: false
        default: "app"
      build_context:
        description: "Repository-relative Docker build context"
        required: false
        default: "."
      dockerfile:
        description: "Repository-relative Dockerfile"
        required: false
        default: "Dockerfile"
      env_vars:
        description: "NexoraEdge build environment variables (JSON)"
        required: false
        default: ""
permissions:
  contents: read
  packages: write
  id-token: write
concurrency:
  group: nexora-oci-\${{ github.event.inputs.deployment_id }}
  cancel-in-progress: false
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 25
    permissions:
      contents: read
      packages: write
      id-token: write
    env:
      DEPLOYMENT_ID: \${{ inputs.deployment_id }}
      EXPECTED_COMMIT: \${{ inputs.commit_sha }}
      NEXORA_API: \${{ inputs.nexora_api }}
      OIDC_AUDIENCE: \${{ inputs.oidc_audience }}
      IMAGE_NAME: ghcr.io/\${{ github.repository_owner }}/\${{ inputs.image_name }}
      BUILD_CONTEXT: \${{ inputs.build_context }}
      DOCKERFILE: \${{ inputs.dockerfile }}
    steps:
      - name: Check out the exact commit
        uses: actions/checkout@v4
        with:
          ref: \${{ inputs.commit_sha }}
          persist-credentials: false

      - name: Apply NexoraEdge environment variables
        if: \${{ github.event.inputs.env_vars != '' }}
        env:
          NEXORA_ENV_VARS: \${{ github.event.inputs.env_vars }}
        run: node .github/nexora-env.cjs

      - name: Validate source and build paths
        run: |
          set -euo pipefail
          # GHCR paths are lowercase; repository owners may not be.
          IMAGE_NAME="\${IMAGE_NAME,,}"
          echo "IMAGE_NAME=\$IMAGE_NAME" >> "\$GITHUB_ENV"
          [[ "\$EXPECTED_COMMIT" =~ ^[a-fA-F0-9]{40}\$ ]]
          [[ "\$(git rev-parse HEAD)" == "\$EXPECTED_COMMIT" ]]
          [[ "\$IMAGE_NAME" =~ ^ghcr\\.io/[a-z0-9][a-z0-9_.-]{0,127}/[a-z0-9][a-z0-9_.-]{0,127}\$ ]]
          [[ "\$BUILD_CONTEXT" =~ ^[A-Za-z0-9._/-]{1,160}\$ && "\$DOCKERFILE" =~ ^[A-Za-z0-9._/-]{1,160}\$ ]]
          [[ "/\$BUILD_CONTEXT/" != *"/../"* && "/\$DOCKERFILE/" != *"/../"* ]]
          test -d "\$BUILD_CONTEXT" && test -f "\$DOCKERFILE"
          ! find "\$BUILD_CONTEXT" -type l -print -quit | grep -q .
          ! find "\$BUILD_CONTEXT" ! -type d ! -type f -print -quit | grep -q .

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: \${{ github.actor }}
          password: \${{ secrets.GITHUB_TOKEN }}

      - name: Prepare Docker build args
        id: bargs
        env:
          NEXORA_ENV_VARS: \${{ github.event.inputs.env_vars }}
        run: |
          set -euo pipefail
          # NexoraEdge build env vars become Docker build args — apps whose
          # build needs them (e.g. DATABASE_URL for next build) declare the
          # matching ARG in their Dockerfile.
          node -e '
            const vars = JSON.parse(process.env.NEXORA_ENV_VARS || "{}");
            for (const [k, v] of Object.entries(vars)) {
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== "string") continue;
              process.stdout.write(k + "=" + v + "\\n");
            }
          ' > /tmp/nexora-bargs.txt
          {
            echo "args<<NEXORA_ARGS_EOF"
            if [ -s /tmp/nexora-bargs.txt ]; then
              cat /tmp/nexora-bargs.txt
            else
              echo "NEXORA_NO_BUILD_ARGS=1"
            fi
            echo "NEXORA_ARGS_EOF"
          } >> "\$GITHUB_OUTPUT"

      - name: Build and push the image
        id: build
        uses: docker/build-push-action@v6
        with:
          context: \${{ env.BUILD_CONTEXT }}
          file: \${{ env.DOCKERFILE }}
          push: true
          tags: \${{ env.IMAGE_NAME }}:\${{ env.EXPECTED_COMMIT }}
          build-args: \${{ steps.bargs.outputs.args }}
          provenance: false
          sbom: false

      - name: Verify digest and report to NexoraEdge
        env:
          IMAGE_DIGEST: \${{ steps.build.outputs.digest }}
        run: |
          set -euo pipefail
          [[ "\$IMAGE_DIGEST" =~ ^sha256:[a-f0-9]{64}\$ ]]
          docker buildx imagetools inspect "\$IMAGE_NAME@\$IMAGE_DIGEST" > /dev/null
          oidc_url="\${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=\${OIDC_AUDIENCE}"
          oidc_token="\$(curl --fail --silent --show-error \\
            -H "Authorization: Bearer \${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" "\$oidc_url" | jq -er '.value')"
          curl --fail --silent --show-error -X POST \\
            -H "Authorization: Bearer \$oidc_token" -H "Content-Type: application/json" \\
            --data "\$(jq -cn --arg ref "\$IMAGE_NAME" --arg digest "\$IMAGE_NAME@\$IMAGE_DIGEST" \\
              '{imageRef:\$ref,imageDigest:\$digest}')" \\
            "\$NEXORA_API/api/v1/github/deployments/\$DEPLOYMENT_ID/oci-build-result"
`;
}

/* ---------- dispatch (runs inside the deployment waitUntil) ---------- */

export interface OciDispatchOpts {
  deploymentId: string;
  owner: string;
  repo: string;
  branch: string;
  commitSha: string;
  token: string;
  envVars: Record<string, string>;
}

/** Lowercase, GHCR-safe image name for a repo. */
export function imageFor(owner: string, repo: string): string {
  const raw = `${owner}-${repo}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  return raw.slice(0, 100) || "app";
}

function b64Safe(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export async function startOciBuild(ctx: RemoteCtx, opts: OciDispatchOpts): Promise<void> {
  const { owner, repo, branch, commitSha, token, deploymentId } = opts;
  const imageName = imageFor(owner, repo);

  await deployLog(ctx, "step", "Preparing container build on GitHub Actions…");

  // Environment variables travel with the dispatch payload as JSON (same
  // channel and limits as the static build); values never appear in logs.
  const envEntries = Object.entries(opts.envVars).filter(
    ([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === "string"
  );
  let envJson = "";
  if (envEntries.length > 0) {
    envJson = JSON.stringify(Object.fromEntries(envEntries));
    if (envJson.length > MAX_ENV_JSON_BYTES) {
      await deployLog(ctx, "warn", `${envEntries.length} environment variable(s) skipped — combined size over the ${Math.round(MAX_ENV_JSON_BYTES / 1024)} KB dispatch limit`);
      envJson = "";
    } else {
      await deployLog(ctx, "info", `Injecting ${envEntries.length} environment variable(s) into the container build`);
    }
  }

  // 1. Ensure the env loader + OCI workflow exist on the deployed branch.
  const workflow = ociWorkflowYaml();
  const env = envScript();
  const wfExisting = await getFileContents(owner, repo, OCI_WORKFLOW_PATH, branch, token);
  const envExisting = await getFileContents(owner, repo, ENV_PATH, branch, token);
  if (!envExisting || atobSafe(envExisting.content) !== env) {
    await putFileContents(
      owner,
      repo,
      ENV_PATH,
      branch,
      b64Safe(env),
      "chore(nexora): add build environment loader",
      envExisting?.sha ?? null,
      token
    );
  }
  if (!wfExisting || atobSafe(wfExisting.content) !== workflow) {
    await deployLog(ctx, "info", "Installing NexoraEdge OCI build workflow into the repository…");
    await putFileContents(
      owner,
      repo,
      OCI_WORKFLOW_PATH,
      branch,
      b64Safe(workflow),
      "chore(nexora): add OCI container build workflow",
      wfExisting?.sha ?? null,
      token
    );
  }

  // 2. Dispatch the build. The workflow reports back with an OIDC-signed
  //    callback; the callback route drives the deployment to IMAGE_READY.
  await dispatchWorkflow(owner, repo, "nexora-oci-build.yml", branch, {
    deployment_id: deploymentId,
    commit_sha: commitSha,
    nexora_api: getRuntimeEnv("NEXORA_API_URL") ?? "https://nexoraedge.digital",
    oidc_audience: OCI_AUDIENCE,
    image_name: imageName,
    build_context: ".",
    dockerfile: "Dockerfile",
    env_vars: envJson,
  }, token);

  // 3. Marker line — the watchdog reads its timestamp from this log entry.
  await deployLog(ctx, "step", `${OCI_CALLBACK_MARKER} at ${new Date().toISOString()} on commit ${commitSha.slice(0, 7)}`);
  await deployLog(ctx, "info", `Container build queued on GitHub Actions (${owner}/${repo}@${branch}) — image will be published as ghcr.io/${owner.toLowerCase()}/${imageName}:${commitSha.slice(0, 7)}. The workflow reports the digest back to NexoraEdge with a signed callback.`);
}

/* ---------- watchdog (runs inside status-endpoint waitUntil) ---------- */

/**
 * Called from GET /api/deployments and GET /api/deployments/[id] alongside
 * advanceRemoteBuild (each no-ops without its own marker). Throttled by the
 * newest log line, same as the static-build state machine.
 *
 * With a GitHub token it mirrors what the Actions page shows into the
 * deployment log: run status transitions, the current job step, immediate
 * failure with the failed step name + log link, and a missing-callback alarm
 * when the run succeeded but NexoraEdge never heard back.
 */
export async function advanceOciBuild(db: PrismaClient, deploymentId: string, token: string | null): Promise<void> {
  const ctx: RemoteCtx = { db, deploymentId };
  const deployment = await db.deployment.findUnique({ where: { id: deploymentId } });
  if (!deployment) return;
  if (deployment.status !== "BUILDING") return;

  const newestLog = await db.deploymentLog.findFirst({
    where: { deploymentId },
    orderBy: { id: "desc" },
  });
  if (newestLog && Date.now() - newestLog.createdAt.getTime() < 3500) return;

  const marker = await lastLogStartingWith(db, deploymentId, OCI_CALLBACK_MARKER);
  if (!marker) return;
  const dispatchedAt = marker.createdAt.getTime();

  // Prime the throttle gate (debug lines are filtered from client responses).
  await deployLog(ctx, "debug", `poll at ${new Date().toISOString()}`);

  // Mirror the GitHub Actions run into the deployment log.
  if (token && deployment.commitSha) {
    const runs = await listWorkflowRunsForSha(deployment.owner, deployment.repo, deployment.commitSha, token).catch(() => null);
    if (runs) {
      const run = runs
        .filter((r) => Date.parse(r.createdAt) >= dispatchedAt - 30000)
        .sort((a, b) => Math.abs(Date.parse(a.createdAt) - dispatchedAt) - Math.abs(Date.parse(b.createdAt) - dispatchedAt))[0];
      if (run) {
        await logRunTransition(ctx, run);
        if (run.status === "completed") {
          if (run.conclusion === "failure" || run.conclusion === "cancelled") {
            await failWithStep(ctx, deployment, run, token);
            return;
          }
          if (run.conclusion === "success") {
            const successSeen = await lastLogStartingWith(db, deploymentId, `GitHub Actions run #${run.id}`);
            const seenAgo = successSeen ? Date.now() - successSeen.createdAt.getTime() : 0;
            if (seenAgo > 3 * 60 * 1000) {
              await failOci(
                db,
                deploymentId,
                `The image finished building on GitHub Actions, but its verified callback never reached NexoraEdge within 3 minutes — check NEXORA_API/DNS in the workflow. Run: ${run.htmlUrl}`
              );
              return;
            }
          }
        } else if (token) {
          await logCurrentStep(ctx, deployment, run, token);
        }
      }
    }
  }

  const elapsed = Date.now() - dispatchedAt;
  if (elapsed > OCI_TIMEOUT_MS) {
    await failOci(
      db,
      deploymentId,
      "OCI build timed out after 30 minutes without a verified image callback — check the workflow logs in GitHub Actions."
    );
    return;
  }

  // Progress feedback while the image builds (throttled).
  const minutes = Math.floor(elapsed / 60000);
  const progress = `Container build in progress on GitHub Actions — ${minutes} minute(s) since dispatch…`;
  const lastProgress = await db.deploymentLog.findFirst({
    where: { deploymentId, message: progress },
    orderBy: { id: "desc" },
  });
  if (!lastProgress || Date.now() - lastProgress.createdAt.getTime() > PROGRESS_LOG_EVERY_MS) {
    await deployLog(ctx, "info", progress);
  }
}

/** Log the run status only when it actually changed. */
async function logRunTransition(ctx: RemoteCtx, run: { id: number; runNumber: number; status: string }): Promise<void> {
  const prefix = `GitHub Actions run #${run.id}`;
  const last = await lastLogStartingWith(ctx.db, ctx.deploymentId, prefix);
  if (last?.message.includes(`: ${run.status} `)) return;
  await deployLog(ctx, "info", `${prefix} ("${run.runNumber}"): ${run.status} — NexoraEdge is watching it for you…`);
}

/** Log the current in-progress step of the build job, only when it changes. */
async function logCurrentStep(
  ctx: RemoteCtx,
  deployment: { owner: string; repo: string },
  run: { id: number },
  token: string
): Promise<void> {
  const jobs = await getRunJobs(deployment.owner, deployment.repo, run.id, token).catch(() => []);
  const job = jobs[0];
  if (!job) return;
  const current = [...job.steps].reverse().find((s) => s.conclusion === null)?.name ?? job.steps[0]?.name;
  if (!current) return;
  const last = await lastLogStartingWith(ctx.db, ctx.deploymentId, "OCI step: ");
  if (last?.message === `OCI step: ${current}`) return;
  await deployLog(ctx, "info", `OCI step: ${current}`);
}

/** Immediate honest failure with the failed step name and the Actions log link. */
async function failWithStep(
  ctx: RemoteCtx,
  deployment: { owner: string; repo: string },
  run: { id: number; runNumber: number; conclusion: string | null; htmlUrl: string },
  token: string
): Promise<void> {
  let stepHint = "";
  const jobs = await getRunJobs(deployment.owner, deployment.repo, run.id, token).catch(() => []);
  const failedStep = jobs.flatMap((j) => j.steps.filter((s) => s.conclusion === "failure").map((s) => s.name))[0];
  if (failedStep) stepHint = ` (failed step: ${failedStep})`;
  await failOci(
    ctx.db,
    ctx.deploymentId,
    `GitHub Actions OCI build ${run.conclusion ?? "failed"}${stepHint}. Full logs: ${run.htmlUrl}`
  );
}

async function lastLogStartingWith(db: PrismaClient, deploymentId: string, prefix: string) {
  const rows = await db.deploymentLog.findMany({
    where: { deploymentId, message: { startsWith: prefix } },
    orderBy: { id: "desc" },
    take: 1,
  });
  return rows[0] ?? null;
}

function atobSafe(b64: string): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

/** Same failure shape as failRemote in remote-build.ts. */
async function failOci(db: PrismaClient, deploymentId: string, message: string): Promise<void> {
  await db.deploymentLog.create({
    data: { deploymentId, level: "error", message: message.slice(0, 500) },
  });
  await db.deploymentLog.create({
    data: { deploymentId, level: "info", message: "Build failed — no changes were published." },
  });
  const dep = await db.deployment.findUnique({ where: { id: deploymentId }, select: { siteId: true } });
  await db.deployment.update({
    where: { id: deploymentId },
    data: { status: "FAILED", error: message.slice(0, 400), finishedAt: new Date() },
  });
  if (dep) {
    await db.site
      .update({ where: { id: dep.siteId }, data: { status: "FAILED", lastError: message.slice(0, 400) } })
      .catch(() => undefined);
  }
}
