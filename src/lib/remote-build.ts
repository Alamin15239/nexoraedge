/* NexoraEdge remote build — Vercel-style source builds for static-capable
   repos, executed on GitHub Actions (free, per-repo compute).

   Flow:
   1. Pipeline detects a build-required framework with no committed output and
      no server-side markers → startRemoteBuild():
        - ensure the build workflow + export-patch script exist in the repo
          (contents API; needs a token with repo + workflow scopes),
        - dispatch workflow_dispatch with build inputs,
        - log a "[remote] dispatched" marker line.
   2. Status endpoints (GET /api/deployments[/id]) call advanceRemoteBuild()
      as part of each status poll — the client's 1.2s/3s polling drives the
      state machine forward (serverless-safe: no long-running waits).
   3. When the run completes, the artifact zip (nexora-site-<deploymentId>) is
      downloaded, unpacked with a minimal ZIP reader and published to the application database.

   Full-stack repos (API routes, Prisma, next-auth, socket.io…) never reach
   the dispatcher: they fail with an honest list of what static hosting
   cannot serve. */

import type { PrismaClient } from "@prisma/client";
import { SiteError, SITE_LIMITS, contentTypeFor, isIgnoredPath } from "@/lib/sites";
import {
  cancelWorkflowRun,
  deleteArtifact,
  dispatchWorkflow,
  getArtifactZip,
  getFileContents,
  getLatestCommit,
  getRunJobs,
  listRunArtifacts,
  listWorkflowRunsForSha,
  putFileContents,
} from "@/lib/github";
import { deployLog, type RemoteCtx } from "@/lib/remote-build-context";
import { submitProviderStaticFiles } from "@/lib/providers/publish-static";
import { encryptSecret } from "@/lib/secrets";
import { assertAccountStorageQuota } from "@/lib/hosting-entitlements";
import { deleteSiteObjects, getNeonStorageConfig, uploadSiteObjects } from "@/lib/neon-storage";

export const WORKFLOW_PATH = ".github/workflows/nexora-build.yml";
export const PATCH_PATH = ".github/nexora-patch-export.cjs";
export const artifactName = (deploymentId: string) => `nexora-site-${deploymentId}`;
const DISPATCH_MARKER = "[remote] dispatched";
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;
const POLL_LOG_EVERY_MS = 25 * 1000;

/* ---------- files committed to the user's repo ---------- */

export function workflowYaml(): string {
  return `# Managed by NexoraEdge — builds your repository and publishes the static
# output to NexoraEdge hosting. Do not edit by hand; NexoraEdge updates it
# automatically on each deploy.
name: NexoraEdge Build
on:
  workflow_dispatch:
    inputs:
      deployment_id:
        description: "NexoraEdge deployment id"
        required: false
        default: ""
      framework:
        description: "Detected framework key"
        required: false
        default: "node"
      build_command:
        description: "Build command override"
        required: false
        default: ""
      output_dir:
        description: "Static output directory (auto = detect)"
        required: false
        default: "auto"
      next_export:
        description: "Patch next config for static export"
        required: false
        default: "false"
      environment_enabled:
        description: "Whether a one-time environment bundle is available"
        required: false
        default: "false"
permissions:
  contents: read
  id-token: write
concurrency:
  group: nexora-edge-\${{ github.event.inputs.deployment_id }}
  cancel-in-progress: false
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - name: Install dependencies in isolated container
        run: |
          docker run --rm --user "$(id -u):$(id -g)" \\
            -e HOME=/tmp -e npm_config_cache=/tmp/.npm \\
            -v "$GITHUB_WORKSPACE:/workspace" -w /workspace \\
            node:20-bookworm bash -c "npm install --no-audit --no-fund"
      - name: Patch Next.js for static export
        if: \${{ github.event.inputs.next_export == 'true' }}
        run: |
          docker run --rm --user "$(id -u):$(id -g)" \\
            -e HOME=/tmp \\
            -v "$GITHUB_WORKSPACE:/workspace" -w /workspace \\
            node:20-bookworm node .github/nexora-patch-export.cjs
      - name: Load encrypted deployment environment
        if: \${{ github.event.inputs.environment_enabled == 'true' }}
        env:
          NEXORA_DEPLOYMENT_ID: \${{ github.event.inputs.deployment_id }}
        run: |
          set -euo pipefail
          umask 077
          OIDC_RESPONSE=$(curl --fail --silent --show-error \\
            -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \\
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=api://nexoraedge-remote-build")
          OIDC_TOKEN=$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.value)' "$OIDC_RESPONSE")
          RESPONSE_FILE="$RUNNER_TEMP/nexora-env-$GITHUB_RUN_ID.json"
          HTTP_STATUS=""
          for attempt in $(seq 1 30); do
            HTTP_STATUS=$(curl --silent --show-error --output "$RESPONSE_FILE" --write-out "%{http_code}" \\
              -X POST "https://nexoraedge.digital/api/internal/remote-build-secrets" \\
              -H "Authorization: Bearer $OIDC_TOKEN" \\
              -H "Content-Type: application/json" \\
              --data "{\\"deploymentId\\":\\"$NEXORA_DEPLOYMENT_ID\\"}" || true)
            if [ "$HTTP_STATUS" = "200" ]; then break; fi
            if [ "$HTTP_STATUS" != "425" ] && [ -n "$HTTP_STATUS" ] && [ "$HTTP_STATUS" != "000" ]; then
              echo "::error::NexoraEdge refused the deployment environment (HTTP $HTTP_STATUS)"
              cat "$RESPONSE_FILE" >&2 || true
              exit 1
            fi
            sleep 2
          done
          if [ "$HTTP_STATUS" != "200" ]; then
            echo "::error::Timed out waiting for NexoraEdge to bind this workflow run"
            exit 1
          fi
          node - "$RESPONSE_FILE" <<'NODE'
          const fs = require("fs");
          const payload = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
          const env = payload.environment;
          if (!env || typeof env !== "object" || Array.isArray(env)) throw new Error("Invalid environment response");
          for (const [key, raw] of Object.entries(env)) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /^(GITHUB_|RUNNER_|ACTIONS_)/i.test(key) || ["NODE_OPTIONS", "HOME", "PATH", "__proto__", "constructor", "prototype"].includes(key)) {
              throw new Error("Invalid or reserved environment key");
            }
            const value = String(raw);
            const escaped = value.replace(/%/g, "%25").replace(/\\r/g, "%0D").replace(/\\n/g, "%0A");
            process.stdout.write("::add-mask::" + escaped + "\\n");
          }
          fs.writeFileSync(process.argv[2], JSON.stringify({ environment: env }), { mode: 0o600 });
          NODE
      - name: Build
        env:
          NEXORA_BUILD_COMMAND: \${{ github.event.inputs.build_command }}
        run: |
          set -euo pipefail
          CMD="$NEXORA_BUILD_COMMAND"
          ENV_FILE="$RUNNER_TEMP/nexora-env-$GITHUB_RUN_ID.json"
          node - "$ENV_FILE" "$CMD" <<'NODE'
          const fs = require("fs");
          const { spawnSync } = require("child_process");
          const file = process.argv[2];
          const command = process.argv[3] || "npm run build";
          let environment = {};
          if (fs.existsSync(file)) {
            environment = JSON.parse(fs.readFileSync(file, "utf8")).environment || {};
            fs.rmSync(file, { force: true });
          }
          const args = [
            "run", "--rm",
            "--user", process.getuid() + ":" + process.getgid(),
            "-v", process.env.GITHUB_WORKSPACE + ":/workspace",
            "-w", "/workspace",
          ];
          const runnerEnv = { ...process.env };
          delete runnerEnv.ACTIONS_ID_TOKEN_REQUEST_URL;
          delete runnerEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
          delete runnerEnv.GITHUB_TOKEN;
          delete runnerEnv.GH_TOKEN;
          for (const [key, value] of Object.entries(environment)) {
            runnerEnv[key] = String(value);
            args.push("--env", key);
          }
          args.push(
            "--env", "HOME=/tmp",
            "--env", "npm_config_cache=/tmp/.npm",
            "--env", "NEXT_TELEMETRY_DISABLED=1",
            "--env", "CI=true",
            "node:20-bookworm",
            "bash", "-c", command
          );
          const result = spawnSync("docker", args, { stdio: "inherit", env: runnerEnv });
          if (result.error) throw result.error;
          process.exit(result.status ?? 1);
          NODE
      - name: Resolve output directory
        id: out
        env:
          NEXORA_OUTPUT_DIR: \${{ github.event.inputs.output_dir }}
        run: |
          DIR="$NEXORA_OUTPUT_DIR"
          if [ -z "$DIR" ] || [ "$DIR" = "auto" ]; then
            for c in out dist build _site public docs www site; do
              if [ -f "$c/index.html" ]; then DIR="$c"; break; fi
            done
          fi
          if [ ! -f "$DIR/index.html" ]; then
            DIR=$(find . -path ./node_modules -prune -o -name index.html -print 2>/dev/null | head -1 | xargs dirname 2>/dev/null | sed 's|^\\./||')
          fi
          if [ -z "$DIR" ] || [ ! -f "$DIR/index.html" ]; then
            echo "::error::No static output with index.html was produced by the build"
            exit 1
          fi
          echo "NexoraEdge output directory: $DIR"
          echo "dir=$DIR" >> "$GITHUB_OUTPUT"
      - name: Upload site artifact
        uses: actions/upload-artifact@v4
        with:
          name: nexora-site-\${{ github.event.inputs.deployment_id }}
          path: \${{ steps.out.outputs.dir }}
          if-no-files-found: error
`;
}

function patchScript(): string {
  return `// Managed by NexoraEdge — patches next.config for a static export build.
const fs = require("fs");
const candidates = ["next.config.js", "next.config.mjs", "next.config.ts"];
for (const f of candidates) {
  if (!fs.existsSync(f)) continue;
  let src = fs.readFileSync(f, "utf8");
  const before = src;
  if (/output\\s*:/.test(src)) {
    src = src.replace(/output\\s*:\\s*(['"])[^'"]*\\1/, "output: 'export'");
  } else if (/const\\s+nextConfig[^{]*=\\s*\\{/.test(src)) {
    src = src.replace(/(const\\s+nextConfig[^{]*=\\s*\\{)/, "$1\\n  output: 'export',");
  } else if (/export\\s+default\\s*\\{/.test(src)) {
    src = src.replace(/(export\\s+default\\s*\\{)/, "$1\\n  output: 'export',");
  }
  if (src === before) {
    console.error("NexoraEdge: could not patch " + f + " - unrecognised config shape");
    process.exit(1);
  }
  if (/images\\s*:\\s*\\{/.test(src) && !/unoptimized/.test(src)) {
    src = src.replace(/images\\s*:\\s*\\{/, "images: { unoptimized: true,");
  } else if (!/images\\s*:/.test(src)) {
    src = src.replace(/(const\\s+nextConfig[^{]*=\\s*\\{)/, "$1\\n  images: { unoptimized: true },");
    src = src.replace(/(export\\s+default\\s*\\{)/, "$1\\n  images: { unoptimized: true },");
  }
  fs.writeFileSync(f, src);
  console.log("NexoraEdge: patched " + f + " for static export");
  process.exit(0);
}
console.error("NexoraEdge: no next.config file found to patch");
process.exit(1);
`;
}


/* ---------- server-side capability detection ---------- */

const SERVER_DEP_MARKERS: Array<{ dep: string; label: string }> = [
  { dep: "next-auth", label: "next-auth (server sessions)" },
  { dep: "@prisma/client", label: "Prisma ORM" },
  { dep: "prisma", label: "Prisma ORM" },
  { dep: "pg", label: "PostgreSQL client (pg)" },
  { dep: "mysql2", label: "MySQL client (mysql2)" },
  { dep: "mongodb", label: "MongoDB client" },
  { dep: "socket.io", label: "socket.io (WebSocket server)" },
  { dep: "socket.io-client", label: "socket.io (WebSocket server)" },
  { dep: "express", label: "Express server" },
  { dep: "redis", label: "Redis client" },
  { dep: "@vercel/node", label: "Vercel serverless functions" },
];

const SERVER_FILE_PATTERNS: Array<{ test: (p: string) => boolean; label: string }> = [
  {
    test: (p) =>
      /^(src\/)?(app\/api\/.+\/route\.(ts|tsx|js|jsx)|(pages|src\/pages)\/api\/.+\.(ts|tsx|js|jsx))$/.test(p),
    label: "API route handlers",
  },
  { test: (p) => /^(src\/)?middleware\.(ts|js)$/.test(p), label: "middleware (edge/server)" },
  { test: (p) => /^(server|app\/server)\.(ts|js|mjs)$/.test(p), label: "custom Node server" },
  { test: (p) => /^prisma\/schema\.(prisma|sql)$/.test(p), label: "Prisma schema" },
];

export function findServerMarkers(paths: Iterable<string>, pkgJson: unknown): string[] {
  const markers = new Set<string>();
  const deps = ((): Record<string, string> => {
    if (pkgJson && typeof pkgJson === "object") {
      const p = pkgJson as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        // a flat pre-merged dependency map is also accepted
        next?: unknown;
      };
      if (p.dependencies || p.devDependencies) return { ...p.dependencies, ...p.devDependencies };
      return p as unknown as Record<string, string>;
    }
    return {};
  })();
  for (const m of SERVER_DEP_MARKERS) if (deps[m.dep]) markers.add(m.label);
  for (const path of paths) {
    for (const m of SERVER_FILE_PATTERNS) if (m.test(path)) markers.add(m.label);
  }
  return [...markers];
}

export function buildStaticUnsupportedMessage(frameworkLabel: string, markers: string[]): string {
  const list = markers.length ? markers.join(", ") : "server-side code";
  return (
    `${frameworkLabel} detected with server-side features (${list}). ` +
    "NexoraEdge hosting serves static sites — an app like this needs a Node.js server (e.g. Vercel, Railway or Render) for its API and database. " +
    "To deploy on NexoraEdge: commit a static build of the frontend (out/ or dist/) and we will serve it — or deploy a pure static site."
  );
}

/* ---------- build plan from the detected framework ---------- */

export interface BuildPlan {
  frameworkKey: string;
  buildCommand: string; // empty = npm run build
  outputDir: string; // "auto" = detect in the workflow
  nextExport: boolean;
}

export function planBuildForFramework(frameworkLabel: string, deps: Record<string, string>): BuildPlan {
  const has = (d: string) => Boolean(deps[d]);
  if (frameworkLabel === "Next.js") {
    return { frameworkKey: "next", buildCommand: "npx next build", outputDir: "out", nextExport: true };
  }
  if (has("vite") || has("@vitejs/plugin-react") || has("@vitejs/plugin-vue")) {
    return { frameworkKey: "vite", buildCommand: "npm run build", outputDir: "dist", nextExport: false };
  }
  if (frameworkLabel === "Create React App") {
    return { frameworkKey: "cra", buildCommand: "npm run build", outputDir: "build", nextExport: false };
  }
  if (frameworkLabel === "Astro") {
    return { frameworkKey: "astro", buildCommand: "npm run build", outputDir: "dist", nextExport: false };
  }
  if (frameworkLabel === "Gatsby") {
    return { frameworkKey: "gatsby", buildCommand: "npm run build", outputDir: "public", nextExport: false };
  }
  if (frameworkLabel === "Angular") {
    return { frameworkKey: "angular", buildCommand: "npm run build", outputDir: "auto", nextExport: false };
  }
  if (frameworkLabel === "Eleventy") {
    return { frameworkKey: "eleventy", buildCommand: "npm run build", outputDir: "_site", nextExport: false };
  }
  return { frameworkKey: "node", buildCommand: "npm run build", outputDir: "auto", nextExport: false };
}

/* ---------- dispatch (is advanced during deployment polling) ---------- */


export interface DispatchOpts {
  deploymentId: string;
  owner: string;
  repo: string;
  branch: string;
  commitSha: string;
  token: string;
  plan: BuildPlan;
  environment?: Record<string, string>;
}

export async function startRemoteBuild(ctx: RemoteCtx, opts: DispatchOpts): Promise<void> {
  const { owner, repo, branch, token, plan, deploymentId } = opts;
  const environment = opts.environment ?? {};

  await deployLog(ctx, "step", "Preparing remote build on GitHub Actions…");


  // 1. Ensure the workflow + patch + env scripts exist on the deployed branch.
  const workflow = workflowYaml();
  const patch = patchScript();
  const wfExisting = await getFileContents(owner, repo, WORKFLOW_PATH, branch, token);
  const patchExisting = await getFileContents(owner, repo, PATCH_PATH, branch, token);
  if (!patchExisting || atobSafe(patchExisting.content) !== patch) {
    await deployLog(ctx, "info", "Installing NexoraEdge build workflow into the repository…");
    await putFileContents(
      owner,
      repo,
      PATCH_PATH,
      branch,
      btoaSafe(patch),
      "chore(nexora): add static-export patch script",
      patchExisting?.sha ?? null,
      token
    );
  }

  if (!wfExisting || atobSafe(wfExisting.content) !== workflow) {
    await deployLog(ctx, "info", "Installing NexoraEdge build workflow into the repository…");
    await putFileContents(
      owner,
      repo,
      WORKFLOW_PATH,
      branch,
      btoaSafe(workflow),
      "chore(nexora): add NexoraEdge build workflow",
      wfExisting?.sha ?? null,
      token
    );
  }

  // Installing the managed workflow creates commits on the customer branch.
  // Track the exact branch head that GitHub Actions will execute.
  const dispatchCommit = await getLatestCommit(owner, repo, branch, token);
  const [verifiedWorkflow, verifiedPatch] = await Promise.all([
    getFileContents(owner, repo, WORKFLOW_PATH, dispatchCommit.sha, token),
    getFileContents(owner, repo, PATCH_PATH, dispatchCommit.sha, token),
  ]);
  if (
    !verifiedWorkflow ||
    !verifiedPatch ||
    atobSafe(verifiedWorkflow.content) !== workflow ||
    atobSafe(verifiedPatch.content) !== patch
  ) {
    throw new SiteError(
      "The managed NexoraEdge build workflow changed during deployment setup. No environment values were released; retry the deployment."
    );
  }
  await ctx.db.deployment.update({
    where: { id: deploymentId },
    data: { commitSha: dispatchCommit.sha, commitMessage: dispatchCommit.message },
  });

  const hasEnvironment = Object.keys(environment).length > 0;
  await ctx.db.remoteBuildSecret.deleteMany({ where: { deploymentId } });
  await ctx.db.remoteBuildSecret.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  if (hasEnvironment) {
    await ctx.db.remoteBuildSecret.upsert({
      where: { deploymentId },
      create: {
        deploymentId,
        owner,
        repo,
        branch,
        commitSha: dispatchCommit.sha,
        encryptedPayload: encryptSecret(JSON.stringify(environment)),
        expiresAt: new Date(Date.now() + 90 * 60 * 1000),
      },
      update: {
        runId: null,
        owner,
        repo,
        branch,
        commitSha: dispatchCommit.sha,
        encryptedPayload: encryptSecret(JSON.stringify(environment)),
        expiresAt: new Date(Date.now() + 90 * 60 * 1000),
      },
    });
  }

  // Only non-sensitive metadata is passed as workflow input. Environment
  // values remain encrypted in NexoraEdge until the signed job claims them.
  const dispatchRequestedAt = Date.now();
  try {
    await dispatchWorkflow(owner, repo, "nexora-build.yml", branch, {
      deployment_id: deploymentId,
      framework: plan.frameworkKey,
      build_command: plan.buildCommand,
      output_dir: plan.outputDir,
      next_export: plan.nextExport ? "true" : "false",
      environment_enabled: hasEnvironment ? "true" : "false",
    }, token);
  } catch (error) {
    await ctx.db.remoteBuildSecret.deleteMany({ where: { deploymentId } }).catch(() => undefined);
    throw error;
  }

  // Bind the run immediately when GitHub has indexed it; status polling retries
  // this binding if the run has not appeared yet.
  if (hasEnvironment) {
    const runs = await listWorkflowRunsForSha(owner, repo, dispatchCommit.sha, token).catch(() => []);
    const dispatchedRun = runs
      .filter((run) =>
        run.event === "workflow_dispatch" &&
        run.path.split("@")[0] === WORKFLOW_PATH &&
        Date.parse(run.createdAt) >= dispatchRequestedAt - 30_000
      )
      .sort((a, b) => Math.abs(Date.parse(a.createdAt) - dispatchRequestedAt) - Math.abs(Date.parse(b.createdAt) - dispatchRequestedAt))[0];
    if (dispatchedRun) {
      await ctx.db.remoteBuildSecret.updateMany({
        where: { deploymentId, runId: null },
        data: { runId: BigInt(dispatchedRun.id) },
      });
    }
  }

  // 3. Marker line — the poll-driven state machine reads its timestamp.
  await deployLog(ctx, "step", `${DISPATCH_MARKER} at ${new Date().toISOString()} on commit ${dispatchCommit.sha.slice(0, 7)}`);
  const current = await ctx.db.deployment.findUnique({
    where: { id: deploymentId },
    select: { status: true },
  });
  if (current?.status === "CANCELED") {
    // Cancellation may arrive while the dispatch request is in flight.
    await cancelRemoteBuild(ctx.db, deploymentId, token);
    return;
  }
  await deployLog(ctx, "info", `Build queued on GitHub Actions (${owner}/${repo}@${branch}, framework: ${plan.frameworkKey}). NexoraEdge polls the run automatically — keep this page open to watch it live.`);
}

/* ---------- poll-driven state machine (is advanced during status polling) ---------- */

interface AdvanceDeps {
  db: PrismaClient;
  token: string | null;
}

function atobSafe(b64: string): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

function btoaSafe(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function lastLogStartingWith(db: PrismaClient, deploymentId: string, prefix: string) {
  const rows = await db.deploymentLog.findMany({
    where: { deploymentId, message: { startsWith: prefix } },
    orderBy: { id: "desc" },
    take: 1,
  });
  return rows[0] ?? null;
}

/**
 * Called from GET /api/deployments and GET /api/deployments/[id] during status polling.
 * Throttled by the newest log line (any level): skip if a line was written
 * less than 3.5s ago — client polls arrive every 1.2s/3s, so at most one
 * advance runs per ~4s. Level "debug" lines drive the throttle and are
 * filtered from client responses.
 */
export async function advanceRemoteBuild(db: PrismaClient, deploymentId: string, token: string | null): Promise<void> {
  const ctx: RemoteCtx = { db, deploymentId };
  const deployment = await db.deployment.findUnique({ where: { id: deploymentId } });
  if (!deployment) return;
  if (deployment.status !== "BUILDING") return;

  const newestLog = await db.deploymentLog.findFirst({
    where: { deploymentId },
    orderBy: { id: "desc" },
  });
  if (newestLog && Date.now() - newestLog.createdAt.getTime() < 3500) return;

  const marker = await lastLogStartingWith(db, deploymentId, DISPATCH_MARKER);
  if (!marker) return;
  const dispatchedAt = marker.createdAt.getTime();

  // Prime the throttle gate immediately: the debug line (filtered from
  // client responses) makes the next poll wait ~3.5s before advancing again.
  await deployLog(ctx, "debug", `poll at ${new Date().toISOString()}`);

  if (!deployment.commitSha) {
    await failRemote(db, deploymentId, "Remote build dispatched without a commit sha — redeploy.");
    return;
  }

  const runs = await listWorkflowRunsForSha(deployment.owner, deployment.repo, deployment.commitSha, token).catch(
    () => null
  );
  if (!runs) {
    await throttledLog(ctx, "warn", "Could not reach GitHub Actions — will retry on the next poll.");
    return;
  }

  // The run for this deployment: the Actions run created closest to the
  // dispatch time (robust against several deploys of the same commit).
  const run = runs
    .filter((r) =>
      r.event === "workflow_dispatch" &&
      r.path.split("@")[0] === WORKFLOW_PATH &&
      Date.parse(r.createdAt) >= dispatchedAt - 30000
    )
    .sort((a, b) => Math.abs(Date.parse(a.createdAt) - dispatchedAt) - Math.abs(Date.parse(b.createdAt) - dispatchedAt))[0];
  if (!run) {
    if (Date.now() - dispatchedAt > 3 * 60 * 1000) {
      await failRemote(
        db,
        deploymentId,
        "GitHub Actions never picked up the build run in 3 minutes — is Actions enabled for this repository?"
      );
      return;
    }
    await throttledLog(ctx, "info", "Waiting for GitHub Actions to pick up the build…");
    return;
  }

  // The broker releases environment values only to this exact run id.
  await db.remoteBuildSecret.updateMany({
    where: { deploymentId, runId: null },
    data: { runId: BigInt(run.id) },
  });

  if (run.status === "completed") {
    if (run.conclusion === "success") {
      await finishRemoteSuccess(db, ctx, deployment, run.id, token);
    } else {
      await finishRemoteFailure(db, ctx, deployment, run, token);
    }
    return;
  }

  // Still queued / in progress — log only genuine state transitions.
  await logRunTransition(ctx, run.id, run.runNumber, run.status);

  if (Date.now() - dispatchedAt > BUILD_TIMEOUT_MS) {
    if (token) await cancelWorkflowRun(deployment.owner, deployment.repo, run.id, token);
    await failRemote(db, deploymentId, `Remote build timed out after ${BUILD_TIMEOUT_MS / 60000} minutes (${run.htmlUrl})`);
  }
}

/**
 * Best-effort cancellation of the matching GitHub Actions run after the
 * database deployment has been marked CANCELED. A completed/canceled DB row
 * is never advanced to artifact publication.
 */
export async function cancelRemoteBuild(db: PrismaClient, deploymentId: string, token: string | null): Promise<void> {
  await db.remoteBuildSecret.deleteMany({ where: { deploymentId } }).catch(() => undefined);
  if (!token) return;
  const deployment = await db.deployment.findUnique({
    where: { id: deploymentId },
    select: { owner: true, repo: true, commitSha: true },
  });
  if (!deployment?.commitSha) return;
  const marker = await lastLogStartingWith(db, deploymentId, DISPATCH_MARKER);
  if (!marker) return;
  const runs = await listWorkflowRunsForSha(deployment.owner, deployment.repo, deployment.commitSha, token).catch(() => []);
  const dispatchedAt = marker.createdAt.getTime();
  const run = runs
    .filter((item) =>
      item.event === "workflow_dispatch" &&
      item.path.split("@")[0] === WORKFLOW_PATH &&
      Date.parse(item.createdAt) >= dispatchedAt - 30_000
    )
    .sort((a, b) => Math.abs(Date.parse(a.createdAt) - dispatchedAt) - Math.abs(Date.parse(b.createdAt) - dispatchedAt))[0];
  if (run && run.status !== "completed") {
    await cancelWorkflowRun(deployment.owner, deployment.repo, run.id, token).catch(() => undefined);
  }
}

/** Log a run-status line only when the status actually changed. */
async function logRunTransition(ctx: RemoteCtx, runId: number, runNumber: number, status: string): Promise<void> {
  const prefix = `GitHub Actions run #${runId}`;
  const last = await lastLogStartingWith(ctx.db, ctx.deploymentId, prefix);
  if (last?.message.includes(`: ${status} `)) return;
  await deployLog(ctx, "info", `${prefix} ("${runNumber}"): ${status} — NexoraEdge is polling for you…`);
}

async function throttledLog(ctx: RemoteCtx, level: "info" | "warn", message: string): Promise<void> {
  // Log only if the same message was not logged recently (state-transition style).
  const rows = await ctx.db.deploymentLog.findMany({
    where: { deploymentId: ctx.deploymentId, message, level },
    orderBy: { id: "desc" },
    take: 1,
  });
  const last = rows[0];
  if (last && Date.now() - last.createdAt.getTime() < POLL_LOG_EVERY_MS) return;
  await deployLog(ctx, level, message);
}

async function failRemote(db: PrismaClient, deploymentId: string, message: string): Promise<void> {
  await db.remoteBuildSecret.deleteMany({ where: { deploymentId } }).catch(() => undefined);
  const dep = await db.deployment.findUnique({ where: { id: deploymentId }, select: { siteId: true } });
  if (!dep) return;
  const changed = await db.deployment.updateMany({
    where: { id: deploymentId, status: { in: ["BUILDING", "DEPLOYING"] } },
    data: { status: "FAILED", error: message.slice(0, 400), finishedAt: new Date() },
  });
  if (changed.count !== 1) return;
  await db.deploymentLog.create({
    data: { deploymentId, level: "error", message: message.slice(0, 500) },
  });
  await db.deploymentLog.create({
    data: { deploymentId, level: "info", message: "Build failed — no changes were published." },
  });
  const site = await db.site.findUnique({
    where: { id: dep.siteId },
    select: { status: true, fileCount: true },
  });
  if (site) {
    await db.site.update({
      where: { id: dep.siteId },
      data: {
        // Preserve a previously published version when a new remote build fails.
        status: site.status === "SUSPENDED" ? "SUSPENDED" : site.fileCount > 0 ? "ACTIVE" : "FAILED",
        lastError: message.slice(0, 400),
      },
    }).catch(() => undefined);
  }
}

async function finishRemoteSuccess(
  db: PrismaClient,
  ctx: RemoteCtx,
  deployment: { id: string; siteId: string; owner: string; repo: string },
  runId: number,
  token: string | null
): Promise<void> {
  if (!token) {
    await failRemote(db, deployment.id, "Build succeeded on GitHub Actions, but no saved token is available to download the artifact — reconnect GitHub and redeploy.");
    return;
  }
  // Claim the publish phase atomically. The cancel endpoint only accepts
  // QUEUED/BUILDING deployments, so cancellation cannot race file replacement.
  const claimed = await db.deployment.updateMany({
    where: { id: deployment.id, status: "BUILDING" },
    data: { status: "DEPLOYING" },
  });
  if (claimed.count !== 1) return;
  await deployLog(ctx, "step", "GitHub Actions build succeeded — fetching the built site…");
  const artifacts = await listRunArtifacts(deployment.owner, deployment.repo, runId, token).catch(() => []);
  const artifact = artifacts.find((a) => a.name === artifactName(deployment.id) && !a.expired);
  if (!artifact) {
    await failRemote(db, deployment.id, "Build succeeded, but the NexoraEdge artifact was not found on the run (expired or upload failed). Redeploy to retry.");
    return;
  }
  await deployLog(ctx, "info", `Downloading artifact "${artifact.name}" (${(artifact.sizeInBytes / 1048576).toFixed(2)} MB)…`);
  const zip = await getArtifactZip(deployment.owner, deployment.repo, artifact.id, token).catch((e) => {
    void e;
    return null;
  });
  if (!zip) {
    await failRemote(db, deployment.id, "Could not download the build artifact from GitHub — redeploy to retry.");
    return;
  }
  void deleteArtifact(deployment.owner, deployment.repo, artifact.id, token);

  let entries: Array<{ path: string; data: Uint8Array }>;
  try {
    entries = await unzip(zip);
  } catch {
    await failRemote(db, deployment.id, "The build artifact could not be unpacked (invalid zip).");
    return;
  }
  // upload-artifact zips keep the output dir as a common prefix — strip it.
  const stripped = stripCommonPrefix(entries);
  const files = collectArtifactFiles(stripped);
  if (!files.has("index.html")) {
    await failRemote(db, deployment.id, "The build artifact contains no index.html — check the build output configuration.");
    return;
  }
  await deployLog(ctx, "info", `Artifact unpacked: ${files.size} file(s), ${(sumBytes(files) / 1048576).toFixed(2)} MB`);

  try {
    const submittedToProvider = await submitProviderStaticFiles(db, deployment.siteId, deployment.id, files);
    if (submittedToProvider) {
      await deployLog(ctx, "info", "Hosting provider accepted the deployment; waiting for its READY status.");
      return;
    }
    await deployLog(ctx, "step", "Publishing to NexoraEdge edge storage…");
    await publishFiles(db, ctx, deployment.siteId, files, deployment.owner, deployment.repo, deployment.id);
  } catch {
    await failRemote(db, deployment.id, "Could not publish the built files atomically. The previous site version was preserved.");
    return;
  }

  const sub = await db.site.findUnique({ where: { id: deployment.siteId }, select: { subdomain: true } });
  await deployLog(ctx, "step", `Deployment READY — live at https://nexoraedge.digital/s/${sub?.subdomain ?? ""}`);
  const completed = await db.deployment.updateMany({
    where: { id: deployment.id, status: "DEPLOYING" },
    data: {
      status: "SUCCESS",
      fileCount: files.size,
      totalSize: sumBytes(files),
      warnings: "Built on GitHub Actions by NexoraEdge",
      finishedAt: new Date(),
    },
  });
  if (completed.count === 1) {
    await db.site.update({ where: { id: deployment.siteId }, data: { status: "ACTIVE", lastError: null } }).catch(() => undefined);
  }
}

async function finishRemoteFailure(
  db: PrismaClient,
  ctx: RemoteCtx,
  deployment: { id: string; siteId: string; owner: string; repo: string },
  run: { id: number; conclusion: string | null; htmlUrl: string; runNumber: number },
  token: string | null
): Promise<void> {
  let stepHint = "";
  if (token) {
    const jobs = await getRunJobs(deployment.owner, deployment.repo, run.id, token).catch(() => []);
    const failedSteps = jobs.flatMap((j) => j.steps.filter((s) => s.conclusion === "failure").map((s) => s.name));
    if (failedSteps.length) stepHint = ` (failed step: ${failedSteps[0]})`;
  }
  await failRemote(
    db,
    deployment.id,
    `GitHub Actions run #${run.runNumber} finished with "${run.conclusion ?? "unknown"}"${stepHint}. Full logs: ${run.htmlUrl}`
  );
}

/* ---------- artifact zip → deployable files ---------- */

function readU32(b: Uint8Array, off: number): number {
  return b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24);
}
function readU16(b: Uint8Array, off: number): number {
  return b[off] | (b[off + 1] << 8);
}

/** Minimal ZIP reader: central directory + stored / deflate-raw entries. */
export async function unzip(zip: Uint8Array): Promise<Array<{ path: string; data: Uint8Array }>> {
  // Locate End Of Central Directory (signature 0x06054b50) within the tail.
  let eocd = -1;
  const scanFrom = Math.max(0, zip.length - 66000);
  for (let i = zip.length - 22; i >= scanFrom; i--) {
    if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 0x05 && zip[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SiteError("Not a valid zip archive (no central directory)");
  const entryCount = readU16(zip, eocd + 10);
  let cdOffset = readU32(zip, eocd + 16);

  const entries: Array<{ path: string; data: Uint8Array }> = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < entryCount; n++) {
    if (cdOffset + 46 > zip.length) break;
    if (!(zip[cdOffset] === 0x50 && zip[cdOffset + 1] === 0x4b && zip[cdOffset + 2] === 0x01 && zip[cdOffset + 3] === 0x02)) break;
    const method = readU16(zip, cdOffset + 10);
    const compressedSize = readU32(zip, cdOffset + 20);
    const nameLen = readU16(zip, cdOffset + 28);
    const extraLen = readU16(zip, cdOffset + 30);
    const commentLen = readU16(zip, cdOffset + 32);
    const localOffset = readU32(zip, cdOffset + 42);
    const name = decoder.decode(zip.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue; // directory entry

    // Local header: skip its own name+extra (may differ from central dir with data descriptors).
    if (localOffset + 30 > zip.length) continue;
    const lNameLen = readU16(zip, localOffset + 26);
    const lExtraLen = readU16(zip, localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zip.length) continue;
    const raw = zip.subarray(dataStart, dataEnd);
    if (method === 0) {
      entries.push({ path: name, data: new Uint8Array(raw) });
    } else if (method === 8) {
      entries.push({ path: name, data: await inflateRaw(raw) });
    } else {
      throw new SiteError(`Unsupported zip compression method ${method} for ${name}`);
    }
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function stripCommonPrefix(entries: Array<{ path: string; data: Uint8Array }>): Array<{ path: string; data: Uint8Array }> {
  if (entries.length === 0) return entries;
  const firstSegments = new Set(entries.map((e) => e.path.split("/")[0]));
  if (firstSegments.size !== 1) return entries;
  const prefix = `${[...firstSegments][0]}/`;
  return entries.map((e) => ({ path: e.path.slice(prefix.length), data: e.data })).filter((e) => e.path.length > 0);
}

function collectArtifactFiles(entries: Array<{ path: string; data: Uint8Array }>): Map<string, { data: Uint8Array; contentType: string }> {
  const files = new Map<string, { data: Uint8Array; contentType: string }>();
  let totalSize = 0;
  let skippedTooBig = 0;
  for (const entry of entries) {
    if (isIgnoredPath(entry.path)) continue;
    if (entry.data.length > SITE_LIMITS.maxFileBytes) {
      skippedTooBig += 1;
      continue;
    }
    if (files.size >= SITE_LIMITS.maxFiles) break;
    if (totalSize + entry.data.length > SITE_LIMITS.maxTotalBytes) break;
    files.set(entry.path, { data: entry.data, contentType: contentTypeFor(entry.path) });
    totalSize += entry.data.length;
  }
  return files;
}

function sumBytes(files: Map<string, { data: Uint8Array; contentType: string }>): number {
  let total = 0;
  for (const f of files.values()) total += f.data.length;
  return total;
}

/* ---------- publish (shared shape with deploy-pipeline.publish) ---------- */

async function publishFiles(
  db: PrismaClient,
  ctx: RemoteCtx,
  siteId: string,
  files: Map<string, { data: Uint8Array; contentType: string }>,
  owner: string,
  repo: string,
  deploymentId: string
): Promise<void> {
  const storage = getNeonStorageConfig();
  let previousStorageKeys: Array<string | null> = [];
  const uploaded = storage
    ? await uploadSiteObjects(storage, siteId, deploymentId,
        [...files.entries()].map(([path, file]) => ({ path, data: file.data, contentType: file.contentType })))
    : [];
  const uploadedByPath = new Map(uploaded.map((item) => [item.path, item.storageKey]));
  const rows = [...files.entries()].map(([path, file]) => ({
    siteId,
    path,
    contentType: file.contentType,
    size: file.data.length,
    data: storage ? "" : Buffer.from(file.data).toString("base64"),
    storageKey: storage ? uploadedByPath.get(path)! : null,
  }));

  try {
    await db.$transaction(async (tx) => {
      const incomingBytes = rows.reduce((sum, row) => sum + row.size, 0);
      const site = await tx.site.findUnique({ where: { id: siteId }, select: { userId: true } });
      if (!site) throw new SiteError("Site not found; publication was stopped.");
      await assertAccountStorageQuota(tx, site.userId, siteId, incomingBytes);
      if (storage) {
        previousStorageKeys = (await tx.siteFile.findMany({
          where: { siteId, storageKey: { not: null } },
          select: { storageKey: true },
        })).map((row) => row.storageKey);
      }
      await tx.siteFile.deleteMany({ where: { siteId } });
      for (let i = 0; i < rows.length; i += 10) {
        await tx.siteFile.createMany({ data: rows.slice(i, i + 10) });
      }
      await tx.site.update({
        where: { id: siteId },
        data: {
          status: "ACTIVE",
          lastError: null,
          repoUrl: `https://github.com/${owner}/${repo}`,
          fileCount: files.size,
          totalSize: rows.reduce((sum, row) => sum + row.size, 0),
        },
      });
    }, { maxWait: 10_000, timeout: 120_000 });
  } catch (error) {
    if (storage) await deleteSiteObjects(storage, uploaded.map((item) => item.storageKey));
    throw error;
  }
  if (storage) await deleteSiteObjects(storage, previousStorageKeys);
  void ctx;
}
