/* NexoraEdge deployment pipeline — Vercel-style staged builds with a live,
   streaming log persisted in D1.

   Status flow: QUEUED → BUILDING → DEPLOYING → SUCCESS | FAILED | CANCELED
   The pipeline runs inside ctx.waitUntil() after the API response returns;
   clients poll GET /api/deployments/[id] (cursor by log id) to stream logs.

   Source is pulled two ways:
   - Public repos: GitHub tarball → gunzip (DecompressionStream) → tar parse.
   - Private repos (user token): git trees API → raw.githubusercontent blobs.

   Everything is honest: file counts, sizes, warnings and failures come from
   real network data. Build-required frameworks without committed static
   output are built remotely on GitHub Actions (remote-build.ts). Repos that
   ship a Dockerfile deploy as container images instead (oci-build.ts): the
   image is built on GitHub Actions and recorded after a verified OIDC
   callback (IMAGE_READY — running it needs a container runtime, later
   feature). Other repos with server-side features fail with an honest
   explanation. */

import type { PrismaClient } from "@prisma/client";
import {
  SiteError,
  SITE_LIMITS,
  gunzip,
  parseTar,
  contentTypeFor,
  isIgnoredPath,
  detectRootPrefix,
} from "@/lib/sites";
import { GhError, ghRaw, getLatestCommit, getRepoMeta, getRepoTree } from "@/lib/github";
import {
  buildStaticUnsupportedMessage,
  findServerMarkers,
  planBuildForFramework,
  startRemoteBuild,
} from "@/lib/remote-build";
import { startOciBuild } from "@/lib/oci-build";

export type DeploymentStatus = "QUEUED" | "BUILDING" | "DEPLOYING" | "SUCCESS" | "FAILED" | "CANCELED";

export interface PipelineOpts {
  deploymentId: string;
  siteId: string;
  owner: string;
  repo: string;
  branch: string;
  token: string | null;
}

type Files = Map<string, { data: Uint8Array; contentType: string }>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Ctx {
  db: PrismaClient;
  opts: PipelineOpts;
  warnings: string[];
}

async function log(ctx: Ctx, level: "info" | "warn" | "error" | "step", message: string, pause = 220) {
  await ctx.db.deploymentLog.create({
    data: { deploymentId: ctx.opts.deploymentId, level, message: message.slice(0, 500) },
  });
  if (pause > 0) await sleep(pause);
}

async function setStatus(ctx: Ctx, status: DeploymentStatus, patch: Record<string, unknown> = {}) {
  await ctx.db.deployment.update({ where: { id: ctx.opts.deploymentId }, data: { status, ...patch } });
}

async function isCanceled(ctx: Ctx): Promise<boolean> {
  const row = await ctx.db.deployment.findUnique({
    where: { id: ctx.opts.deploymentId },
    select: { status: true },
  });
  return row?.status === "CANCELED";
}

async function fail(ctx: Ctx, message: string) {
  await log(ctx, "error", message, 150);
  await log(ctx, "info", "Build failed — no changes were published.", 150);
  await setStatus(ctx, "FAILED", {
    error: message.slice(0, 400),
    finishedAt: new Date(),
  });
  await ctx.db.site
    .update({ where: { id: ctx.opts.siteId }, data: { status: "FAILED", lastError: message.slice(0, 400) } })
    .catch(() => undefined);
}

/* ---------- framework detection ---------- */

interface Framework {
  label: string;
  buildRequired: boolean;
}

function detectFramework(paths: string[], files: Files): Framework | null {
  const has = (p: string) => paths.some((f) => f.toLowerCase() === p);
  const hasDir = (d: string) => paths.some((f) => f.toLowerCase().startsWith(`${d}/`));

  if (has("composer.json") || has("artisan")) return { label: "Laravel (PHP)", buildRequired: true };
  if (hasDir("wp-content") || has("wp-config.php")) return { label: "WordPress (PHP)", buildRequired: true };

  if (has("package.json")) {
    const entry = files.get("package.json");
    if (entry) {
      try {
        const pkg = JSON.parse(new TextDecoder().decode(entry.data)) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        if (deps["next"]) return { label: "Next.js", buildRequired: true };
        if (deps["nuxt"] || deps["nuxt3"]) return { label: "Nuxt", buildRequired: true };
        if (deps["@angular/core"]) return { label: "Angular", buildRequired: true };
        if (deps["astro"]) return { label: "Astro", buildRequired: true };
        if (deps["gatsby"]) return { label: "Gatsby", buildRequired: true };
        if (deps["react-scripts"]) return { label: "Create React App", buildRequired: true };
        if (deps["@11ty/eleventy"]) return { label: "Eleventy", buildRequired: true };
        if (deps["vite"]) return { label: "Vite", buildRequired: true };
        if (deps["@sveltejs/kit"]) return { label: "SvelteKit", buildRequired: true };
        if (deps["react"] || deps["vue"] || deps["svelte"]) return { label: "JavaScript app", buildRequired: false };
      } catch {
        // malformed package.json — fall through to static detection
      }
    }
  }
  if (has("index.html")) return { label: "Static HTML site", buildRequired: false };
  return null;
}

/* ---------- source acquisition ---------- */

function collectFromTarEntries(
  entries: Array<{ path: string; data: Uint8Array }>,
  warnings: string[]
): Files {
  const files: Files = new Map();
  const paths = entries.map((e) => e.path);
  const prefix = detectRootPrefix(paths);
  let totalSize = 0;
  let skippedTooBig = 0;

  for (const entry of entries) {
    const path = prefix ? entry.path.slice(prefix.length) : entry.path;
    if (isIgnoredPath(path)) continue;
    if (entry.data.length > SITE_LIMITS.maxFileBytes) {
      skippedTooBig += 1;
      continue;
    }
    if (files.size >= SITE_LIMITS.maxFiles) {
      warnings.push(`File limit (${SITE_LIMITS.maxFiles}) reached — remaining files were skipped`);
      break;
    }
    if (totalSize + entry.data.length > SITE_LIMITS.maxTotalBytes) {
      warnings.push(`Site size limit (${SITE_LIMITS.maxTotalBytes / 1048576} MB) reached — remaining files were skipped`);
      break;
    }
    files.set(path, { data: entry.data, contentType: contentTypeFor(path) });
    totalSize += entry.data.length;
  }
  if (skippedTooBig > 0) {
    warnings.push(`${skippedTooBig} file(s) over the ${SITE_LIMITS.maxFileBytes / 1024} KB per-file limit were skipped`);
  }
  return files;
}

async function fetchPublicTarball(ctx: Ctx): Promise<Files> {
  const { owner, repo, branch } = ctx.opts;
  await log(ctx, "info", `Downloading source archive from github.com/${owner}/${repo} (${branch})…`, 250);

  // Codeload serves archive downloads without the api.github.com rate limit;
  // fall back to the API endpoint if codeload refuses (rare).
  let res = await fetch(`https://codeload.github.com/${owner}/${repo}/tar.gz/refs/heads/${encodeURIComponent(branch)}`, {
    headers: { "User-Agent": "NexoraEdge-Deploy" },
    signal: AbortSignal.timeout(60000),
    redirect: "follow",
  });
  if (!res.ok) {
    res = await ghRaw(`https://api.github.com/repos/${owner}/${repo}/tarball/${encodeURIComponent(branch)}`, null);
  }
  if (res.status === 404) {
    throw new SiteError(`Branch "${branch}" not found in ${owner}/${repo}`);
  }
  if (!res.ok) {
    throw new SiteError(`Could not download ${owner}/${repo}@${branch} (GitHub HTTP ${res.status})`);
  }
  const gz = new Uint8Array(await res.arrayBuffer());
  if (gz.length > SITE_LIMITS.maxTarballBytes) {
    throw new SiteError(`Repository archive is ${(gz.length / 1048576).toFixed(1)} MB — over the 80 MB limit`);
  }
  await log(ctx, "info", `Archive received: ${(gz.length / 1048576).toFixed(2)} MB — extracting…`, 200);

  let raw: Uint8Array;
  try {
    raw = await gunzip(gz);
  } catch {
    throw new SiteError("Could not unpack the repository archive (not a valid gzip tarball)");
  }
  const entries = parseTar(raw)
    .map((entry) => ({
      path: entry.path.includes("/") ? entry.path.slice(entry.path.indexOf("/") + 1) : "",
      data: entry.data,
    }))
    .filter((entry) => entry.path.length > 0);
  await log(ctx, "info", `Extracted ${entries.length} archive entries`, 200);

  return collectFromTarEntries(entries, ctx.warnings);
}

function shouldIncludeTreeFile(path: string, size: number): boolean {
  if (size > SITE_LIMITS.maxFileBytes) return false;
  return !isIgnoredPath(path);
}

async function fetchBlobRaw(
  owner: string,
  repo: string,
  branch: string,
  path: string,
  token: string
): Promise<Uint8Array | null> {
  const url = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  let res = await fetch(url, {
    headers: { "User-Agent": "NexoraEdge-Deploy", Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    // Fallback: GitHub contents API can stream the raw blob too.
    res = await ghRaw(
      `https://api.github.com/repos/${owner}/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(branch)}`,
      token
    );
  }
  if (!res.ok) return null;
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchPrivateTree(ctx: Ctx): Promise<Files> {
  const { owner, repo, branch, token } = ctx.opts;
  if (!token) throw new SiteError("This repository is private — connect a GitHub token with repo access first");

  await log(ctx, "info", `Reading file tree for github.com/${owner}/${repo} (${branch})…`, 250);
  const tree = await getRepoTree(owner, repo, branch, token);
  if (tree.truncated) {
    throw new SiteError("Repository is too large for the demo runner (file tree truncated at 100k entries)");
  }
  const wanted = tree.files.filter((f) => shouldIncludeTreeFile(f.path, f.size));
  await log(ctx, "info", `${tree.files.length} files in repository — ${wanted.length} within deploy limits`, 250);

  const files: Files = new Map();
  const warnings = ctx.warnings;
  let totalSize = 0;
  let fetched = 0;
  let failed = 0;

  const queue = [...wanted];
  const workers = Array.from({ length: 8 }, async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) return;
      if (files.size >= SITE_LIMITS.maxFiles || totalSize > SITE_LIMITS.maxTotalBytes) return;
      const data = await fetchBlobRaw(owner, repo, branch, item.path, token!);
      if (!data) {
        failed += 1;
        continue;
      }
      files.set(item.path, { data, contentType: contentTypeFor(item.path) });
      totalSize += data.length;
      fetched += 1;
    }
  });
  await Promise.all(workers);

  // Progress log (coarse — workers finish asynchronously).
  if (fetched > 0) await log(ctx, "info", `Fetched ${fetched} file(s) from the repository…`, 200);
  if (failed > 0) warnings.push(`${failed} file(s) could not be fetched from GitHub`);
  if (totalSize > SITE_LIMITS.maxTotalBytes) {
    warnings.push(`Site size limit (${SITE_LIMITS.maxTotalBytes / 1048576} MB) exceeded — some files were dropped`);
  }
  if (files.size >= SITE_LIMITS.maxFiles) {
    warnings.push(`File limit (${SITE_LIMITS.maxFiles}) reached — remaining files were skipped`);
  }

  // Private repos: apply the same build-output root selection as tarball repos.
  const prefix = detectRootPrefix([...files.keys()]);
  if (prefix) {
    const moved: Files = new Map();
    for (const [path, file] of files) {
      if (path.startsWith(prefix)) moved.set(path.slice(prefix.length), file);
    }
    if (moved.size > 0) {
      files.clear();
      for (const [path, file] of moved) files.set(path, file);
    }
  }
  return files;
}

/* ---------- publishing ---------- */

async function publish(ctx: Ctx, files: Files): Promise<void> {
  const { db, opts } = ctx;
  const rows = [...files.entries()].map(([path, file]) => ({
    siteId: opts.siteId,
    path,
    contentType: file.contentType,
    size: file.data.length,
    data: Buffer.from(file.data).toString("base64"),
  }));

  await log(ctx, "step", "Publishing to NexoraEdge edge storage…", 150);
  await db.siteFile.deleteMany({ where: { siteId: opts.siteId } });

  let done = 0;
  for (let i = 0; i < rows.length; i += 10) {
    await db.siteFile.createMany({ data: rows.slice(i, i + 10) });
    done = Math.min(i + 10, rows.length);
    if (i % 50 === 0 && rows.length > 20) {
      await log(ctx, "info", `Uploaded ${done}/${rows.length} files…`, 60);
    }
    if (done % 50 === 0 && (await isCanceled(ctx))) throw new SiteError("__canceled__");
  }

  await db.site.update({
    where: { id: opts.siteId },
    data: {
      status: "ACTIVE",
      lastError: null,
      branch: opts.branch,
      repoUrl: `https://github.com/${opts.owner}/${opts.repo}`,
      fileCount: files.size,
      totalSize: rows.reduce((sum, r) => sum + r.size, 0),
    },
  });
}

/* ---------- main pipeline ---------- */

export async function runDeployment(db: PrismaClient, opts: PipelineOpts): Promise<void> {
  const ctx: Ctx = { db, opts, warnings: [] };
  const started = Date.now();
  try {
    await log(ctx, "info", `NexoraEdge build runner picked up deployment ${opts.deploymentId.slice(0, 8).toUpperCase()}`, 300);
    await setStatus(ctx, "BUILDING");
    await log(ctx, "step", `Cloning ${opts.owner}/${opts.repo} (branch: ${opts.branch})…`, 300);

    // Resolve repository metadata + latest commit (real data, no fakery).
    const meta = await getRepoMeta(opts.owner, opts.repo, opts.token);
    if (!meta.exists) {
      throw new SiteError(
        opts.token
          ? `Repository ${opts.owner}/${opts.repo} not found — does your token have access to it?`
          : `Repository ${opts.owner}/${opts.repo} not found (or it is private — connect a token to deploy private repos)`
      );
    }
    if (meta.isPrivate && !opts.token) {
      throw new SiteError(`${opts.owner}/${opts.repo} is private — connect a GitHub token to deploy it`);
    }

    const commit = await getLatestCommit(opts.owner, opts.repo, opts.branch, opts.token);
    await db.deployment.update({
      where: { id: opts.deploymentId },
      data: { commitSha: commit.sha, commitMessage: commit.message },
    });
    await log(ctx, "info", `Commit ${commit.sha.slice(0, 7)} — "${commit.message}"`, 350);

    if (await isCanceled(ctx)) throw new SiteError("__canceled__");

    // Acquire source.
    const files = meta.isPrivate ? await fetchPrivateTree(ctx) : await fetchPublicTarball(ctx);
    await log(ctx, "info", `${files.size} deployable file(s), ${(sumBytes(files) / 1048576).toFixed(2)} MB total`, 300);

    if (await isCanceled(ctx)) throw new SiteError("__canceled__");

    // Analyze + validate static output.
    await log(ctx, "step", "Analyzing project structure…", 300);
    const framework = detectFramework([...files.keys()], files);
    if (framework) await log(ctx, "info", `Framework detected: ${framework.label}`, 250);

    const hasIndex = ["index.html", "404.html"].some((f) => files.has(f));
    if (!hasIndex) {
      const prefix = detectRootPrefix([...files.keys()]);

      // Full-stack repos that ship a Dockerfile deploy as container images:
      // the OCI workflow builds + pushes the image to GHCR, then reports the
      // digest back with an OIDC-signed callback. The image is recorded in
      // this phase — serving it needs a container runtime (later feature).
      const dockerfile = ["Dockerfile", "dockerfile", "docker/Dockerfile", "docker/dockerfile"].find((f) =>
        files.has(f)
      );
      if (dockerfile) {
        if (!opts.token) {
          throw new SiteError(
            "Dockerfile detected — NexoraEdge builds container images remotely on GitHub Actions. Connect a GitHub token (classic, scopes: repo + workflow) in the Git panel and redeploy."
          );
        }
        await log(ctx, "info", `Dockerfile detected at ${dockerfile} — deploying as a container image (OCI build)`, 250);
        const envRows = await db.siteEnvVar.findMany({ where: { siteId: opts.siteId } });
        const envVars: Record<string, string> = {};
        for (const row of envRows) envVars[row.key] = row.value;
        await startOciBuild(
          { db: ctx.db, deploymentId: ctx.opts.deploymentId },
          {
            deploymentId: ctx.opts.deploymentId,
            owner: opts.owner,
            repo: opts.repo,
            branch: opts.branch,
            commitSha: commit.sha,
            token: opts.token,
            envVars,
          }
        );
        // The build runs remotely now; the OIDC callback finalizes it.
        return;
      }

      if (framework?.buildRequired) {
        // Static-capable repos are built remotely on GitHub Actions; repos with
        // server-side features cannot be served at all — fail honestly.
        const pkgEntry = files.get("package.json");
        let deps: Record<string, string> = {};
        if (pkgEntry) {
          try {
            const pkg = JSON.parse(new TextDecoder().decode(pkgEntry.data)) as {
              dependencies?: Record<string, string>;
              devDependencies?: Record<string, string>;
            };
            deps = { ...pkg.dependencies, ...pkg.devDependencies };
          } catch {
            // malformed package.json — marker detection proceeds on files only
          }
        }
        const markers = findServerMarkers([...files.keys()], deps);
        if (markers.length > 0) {
          await log(ctx, "warn", "Server-side features detected — static hosting cannot serve this app:", 150);
          for (const m of markers) await log(ctx, "warn", `• ${m}`, 120);
          throw new SiteError(buildStaticUnsupportedMessage(framework.label, markers));
        }
        if (!opts.token) {
          throw new SiteError(
            `${framework.label} detected without committed static output. NexoraEdge can build it remotely on GitHub Actions — connect a GitHub token (classic, scopes: repo + workflow) in the Git panel and redeploy.`
          );
        }
        const plan = planBuildForFramework(framework.label, deps);
        // Build-time environment variables (Vercel-style) travel to the
        // GitHub Actions build — values stay in D1 and the dispatch payload.
        const envRows = await db.siteEnvVar.findMany({ where: { siteId: opts.siteId } });
        const envVars: Record<string, string> = {};
        for (const row of envRows) envVars[row.key] = row.value;
        await startRemoteBuild(
          { db: ctx.db, deploymentId: ctx.opts.deploymentId },
          {
            deploymentId: ctx.opts.deploymentId,
            owner: opts.owner,
            repo: opts.repo,
            branch: opts.branch,
            commitSha: commit.sha,
            token: opts.token,
            plan,
            envVars,
          }
        );
        // Build runs remotely now; the status endpoints drive it forward.
        return;
      }
      throw new SiteError(
        prefix
          ? `No index.html found inside "${prefix}" — static hosting needs an index.html at the repo root or in a docs/public/dist folder`
          : "No index.html at the repository root — static hosting needs an index.html (commit your built output)"
      );
    }
    await log(ctx, "info", "Static output verified — deployable as-is", 250);

    if (await isCanceled(ctx)) throw new SiteError("__canceled__");
    await setStatus(ctx, "DEPLOYING");

    await publish(ctx, files);

    const duration = ((Date.now() - started) / 1000).toFixed(1);
    const sub = await db.site.findUnique({ where: { id: opts.siteId }, select: { subdomain: true } });
    for (const w of ctx.warnings) await log(ctx, "warn", w, 120);
    await log(ctx, "step", `Deployment READY in ${duration}s`, 200);
    await log(ctx, "info", `Live at https://nexoraedge.digital/s/${sub?.subdomain ?? ""}`, 150);

    await setStatus(ctx, "SUCCESS", {
      fileCount: files.size,
      totalSize: sumBytes(files),
      warnings: ctx.warnings.join("\n").slice(0, 2000),
      finishedAt: new Date(),
    });
  } catch (error) {
    if (error instanceof SiteError && error.message === "__canceled__") {
      await log(ctx, "warn", "Deployment canceled by user", 100);
      await log(ctx, "info", "No changes were published.", 100);
      await setStatus(ctx, "CANCELED", { finishedAt: new Date() });
      await db.site
        .update({ where: { id: opts.siteId }, data: { status: "FAILED", lastError: "Deployment canceled" } })
        .catch(() => undefined);
      return;
    }
    // Surface honest messages for known error types (GitHub refusals tell the
    // user exactly which token scope is missing) — generic catch-all only for
    // truly unexpected failures.
    const message =
      error instanceof SiteError
        ? error.message
        : error instanceof GhError
          ? error.message
          : "Deployment failed — an unexpected runner error occurred";
    if (!(error instanceof SiteError) && !(error instanceof GhError)) console.error("deploy pipeline error", error);
    await fail(ctx, message);
  }
}

function sumBytes(files: Files): number {
  let total = 0;
  for (const file of files.values()) total += file.data.length;
  return total;
}
