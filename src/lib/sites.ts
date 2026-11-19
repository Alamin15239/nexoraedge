/* Git-repo → static-site hosting engine.
   Pulls a public GitHub repository tarball, unpacks gzip+tar in-memory
   (Web APIs only — DecompressionStream + a minimal tar reader), and stores
   the static assets in D1 for serving under /s/{subdomain}.

   Limits (v1): 400 files, 100 KB per file, 6 MB per site. Bigger files are
   skipped and reported as warnings. */

import type { PrismaClient } from "@prisma/client";
import type { SiteItem } from "@/lib/types";

export class SiteError extends Error {}

export function toSiteItem(site: {
  id: string;
  subdomain: string;
  name: string;
  repoUrl: string;
  branch: string;
  fileCount: number;
  totalSize: number;
  status: string;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}): SiteItem {
  return {
    id: site.id,
    subdomain: site.subdomain,
    name: site.name,
    repoUrl: site.repoUrl,
    branch: site.branch,
    fileCount: site.fileCount,
    totalSize: site.totalSize,
    status: site.status === "FAILED" ? "FAILED" : "ACTIVE",
    lastError: site.lastError,
    warnings: [],
    url: `/s/${site.subdomain}`,
    createdAt: site.createdAt.toISOString(),
    updatedAt: site.updatedAt.toISOString(),
  };
}

export const SITE_LIMITS = {
  maxFiles: 400,
  maxFileBytes: 100 * 1024,
  maxTotalBytes: 6 * 1024 * 1024,
  maxTarballBytes: 80 * 1024 * 1024,
};

const IGNORED_PREFIXES = [".git/", "node_modules/", "__macosx/"];
const COMMON_BUILD_DIRS = ["docs", "public", "dist", "build", "site", "out", "_site", "html"];

export interface ParsedRepo {
  owner: string;
  repo: string;
  branch?: string;
}

export function parseRepoInput(input: string): ParsedRepo {
  const value = input.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const urlMatch = value.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/tree\/(.+))?$/i
  );
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2], branch: urlMatch[3]?.trim() || undefined };
  }
  const shortMatch = value.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (shortMatch) return { owner: shortMatch[1], repo: shortMatch[2] };
  throw new SiteError("Enter a GitHub repo like owner/my-site or https://github.com/owner/my-site");
}

export function slugifySubdomain(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}

export function isValidSubdomain(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{2,29}$/.test(slug) && !/--/.test(slug);
}

async function fetchRepoMeta(owner: string, repo: string): Promise<{ defaultBranch: string }> {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: { "User-Agent": "NexoraEdge", Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new SiteError(
      res.status === 404
        ? `GitHub repository ${owner}/${repo} not found — public repos only (private repos need a token, not supported yet)`
        : `GitHub API returned ${res.status} while resolving ${owner}/${repo}`
    );
  }
  const meta = (await res.json()) as { default_branch?: string; private?: boolean };
  if (meta.private) throw new SiteError(`${owner}/${repo} is private — only public repos can be deployed`);
  return { defaultBranch: meta.default_branch || "main" };
}

async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readOctal(header: Uint8Array, start: number, length: number): number {
  const slice = header.subarray(start, start + length);
  let value = 0;
  for (const byte of slice) {
    if (byte === 0 || byte === 0x20) break;
    value = value * 8 + (byte - 0x30);
  }
  return value;
}

function readString(header: Uint8Array, start: number, length: number): string {
  const slice = header.subarray(start, start + length);
  const end = slice.indexOf(0);
  return new TextDecoder().decode(slice.subarray(0, end === -1 ? slice.length : end));
}

export interface TarEntry {
  path: string;
  data: Uint8Array;
}

export function parseTar(bytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  const decoder = new TextDecoder();
  let offset = 0;

  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header[0] === 0) break;

    const size = readOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156] ?? 0x30);
    let name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    if (prefix) name = `${prefix}/${name}`;

    const dataStart = offset + 512;
    const dataEnd = Math.min(dataStart + size, bytes.length);
    const data = bytes.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === "0" || typeflag === "\0") entries.push({ path: name, data });
    // directories ("5"), pax headers ("x"/"g"), long-name entries ("L"/"K"), symlinks ("2") — skipped
  }
  return entries;
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
  csv: "text/csv",
  webmanifest: "application/manifest+json",
};

export function contentTypeFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

export interface DeployResult {
  fileCount: number;
  totalSize: number;
  warnings: string[];
  branch: string;
  subdomain: string;
  name: string;
}

interface SiteRow {
  id: string;
  subdomain: string;
  name: string;
}

/** Deploy (or redeploy) a static site from a public GitHub repo into D1. */
export async function deploySiteFromRepo(
  db: PrismaClient,
  userId: string,
  opts: { repoInput: string; branch?: string; subdomain?: string; siteId?: string }
): Promise<DeployResult> {
  const { owner, repo, branch: branchFromUrl } = parseRepoInput(opts.repoInput);
  const meta = await fetchRepoMeta(owner, repo);
  const branch = opts.branch?.trim() || branchFromUrl || meta.defaultBranch;

  const tarball = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/tarball/${encodeURIComponent(branch)}`,
    {
      headers: { "User-Agent": "NexoraEdge", Accept: "application/vnd.github+json" },
      redirect: "follow",
      signal: AbortSignal.timeout(30000),
    }
  );
  if (tarball.status === 404) {
    throw new SiteError(`Branch "${branch}" not found in ${owner}/${repo}`);
  }
  if (!tarball.ok) {
    throw new SiteError(`Could not download ${owner}/${repo}@${branch} (GitHub HTTP ${tarball.status})`);
  }

  const gz = new Uint8Array(await tarball.arrayBuffer());
  if (gz.length > SITE_LIMITS.maxTarballBytes) {
    throw new SiteError(`Repository tarball is ${(gz.length / 1048576).toFixed(1)} MB — over the 80 MB limit`);
  }

  let raw: Uint8Array;
  try {
    raw = await gunzip(gz);
  } catch {
    throw new SiteError("Could not unpack the repository archive (not a valid gzip tarball)");
  }

  // GitHub tarballs nest everything under owner-repo-branch/ — strip that root.
  const entries = parseTar(raw)
    .map((entry) => {
      const stripped = entry.path.includes("/") ? entry.path.slice(entry.path.indexOf("/") + 1) : "";
      return { path: stripped, data: entry.data };
    })
    .filter((entry) => entry.path.length > 0);

  // If the repo root has no index.html but a common build/docs dir has one, use that dir.
  let rootPrefix = "";
  const hasRootIndex = entries.some((e) => e.path.toLowerCase() === "index.html");
  if (!hasRootIndex) {
    for (const dir of COMMON_BUILD_DIRS) {
      if (entries.some((e) => e.path.toLowerCase() === `${dir}/index.html`)) {
        rootPrefix = `${dir}/`;
        break;
      }
    }
  }

  const warnings: string[] = [];
  const files = new Map<string, { data: Uint8Array; contentType: string }>();
  let totalSize = 0;
  let skippedTooBig = 0;

  for (const entry of entries) {
    const path = rootPrefix ? entry.path.slice(rootPrefix.length) : entry.path;
    if (!path || path.endsWith("/")) continue;
    const lower = path.toLowerCase();
    if (IGNORED_PREFIXES.some((p) => lower.startsWith(p)) || lower.includes("/.git/") || lower.includes("/node_modules/")) {
      continue;
    }
    if (path.includes("..")) continue; // hard guard; paths are never used for fs access anyway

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
  if (files.size === 0) {
    throw new SiteError("No deployable static files found in this repository/branch");
  }
  if (!["index.html", "404.html"].some((f) => files.has(f))) {
    throw new SiteError(
      rootPrefix
        ? `No index.html found inside "${rootPrefix}" — static hosting needs an index.html at the repo root or in a docs/public/dist folder`
        : "No index.html at the repository root — static hosting needs an index.html (commit your built output)"
    );
  }

  const subdomain = slugifySubdomain(opts.subdomain || repo);
  if (!isValidSubdomain(subdomain)) {
    throw new SiteError("Subdomain must be 3-30 characters: letters, numbers, hyphens");
  }

  const repoUrl = `https://github.com/${owner}/${repo}`;
  let site: SiteRow;

  if (opts.siteId) {
    const existing = await db.site.findFirst({ where: { id: opts.siteId, userId }, select: { id: true, subdomain: true } });
    if (!existing) throw new SiteError("Site not found");
    if (opts.subdomain !== undefined) {
      const clash = await db.site.findUnique({ where: { subdomain }, select: { id: true } });
      if (clash && clash.id !== opts.siteId) throw new SiteError(`Subdomain "${subdomain}" is already in use`);
    }
    await db.siteFile.deleteMany({ where: { siteId: opts.siteId } });
    site = (await db.site.update({
      where: { id: opts.siteId },
      data: {
        repoUrl,
        branch,
        subdomain: opts.subdomain !== undefined ? subdomain : existing.subdomain,
        status: "ACTIVE",
        lastError: null,
        fileCount: files.size,
        totalSize,
      },
      select: { id: true, subdomain: true, name: true },
    })) as SiteRow;
  } else {
    const clash = await db.site.findUnique({ where: { subdomain }, select: { id: true } });
    if (clash) throw new SiteError(`Subdomain "${subdomain}" is already in use — pick another one`);
    const count = await db.site.count({ where: { userId } });
    if (count >= 20) throw new SiteError("Site limit reached (20 sites per account)");
    site = (await db.site.create({
      data: {
        userId,
        subdomain,
        name: repo,
        repoUrl,
        branch,
        fileCount: files.size,
        totalSize,
        status: "ACTIVE",
      },
      select: { id: true, subdomain: true, name: true },
    })) as SiteRow;
  }

  const rows = [...files.entries()].map(([path, file]) => ({
    siteId: site.id,
    path,
    contentType: file.contentType,
    size: file.data.length,
    data: Buffer.from(file.data).toString("base64"),
  }));
  for (let i = 0; i < rows.length; i += 10) {
    await db.siteFile.createMany({ data: rows.slice(i, i + 10) });
  }

  return {
    fileCount: files.size,
    totalSize,
    warnings,
    branch,
    subdomain: site.subdomain,
    name: repo,
  };
}
