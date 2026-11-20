/* Static-site hosting primitives shared by the deploy pipeline:
   repo URL parsing, gzip+tar unpacking (Web APIs only), path rules and
   content types. Assets are stored in D1 and served under /s/{subdomain}.

   Limits (v1): 400 files, 100 KB per file, 6 MB per site. Bigger files are
   skipped and reported as warnings. */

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
  runtime?: string | null;
  runtimeState?: string | null;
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
    status:
      site.status === "FAILED"
        ? "FAILED"
        : site.status === "BUILDING"
          ? "BUILDING"
          : site.status === "IMAGE_READY"
            ? "IMAGE_READY"
            : site.status === "LIVE"
              ? "LIVE"
              : "ACTIVE",
    runtime: site.runtime === "CONTAINER" ? "CONTAINER" : "STATIC",
    runtimeState:
      site.runtimeState === "STOPPED" || site.runtimeState === "STARTING" || site.runtimeState === "RUNNING"
        ? site.runtimeState
        : null,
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

/** Subdomains reserved for platform routing — never claimable as site URLs. */
const RESERVED_SUBDOMAINS = new Set(["by-host", "www", "api", "s", "app", "admin"]);

export function subdomainProblem(slug: string): string | null {
  if (RESERVED_SUBDOMAINS.has(slug)) return `"${slug}" is reserved by the platform — pick another name`;
  return null;
}

export async function gunzip(data: Uint8Array): Promise<Uint8Array> {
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

export interface SiteFileEntry {
  path: string;
  data: Uint8Array;
}

/** True when a path should be excluded from deployment (VCS dirs, junk). */
export function isIgnoredPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (!path || path.endsWith("/")) return true;
  if (path.includes("..")) return true;
  return (
    IGNORED_PREFIXES.some((p) => lower.startsWith(p)) ||
    lower.includes("/.git/") ||
    lower.includes("/node_modules/")
  );
}

/** If the repo root has no index.html but a common build/docs dir does, return that dir prefix. */
export function detectRootPrefix(paths: string[]): string {
  if (paths.some((p) => p.toLowerCase() === "index.html")) return "";
  for (const dir of COMMON_BUILD_DIRS) {
    if (paths.some((p) => p.toLowerCase() === `${dir}/index.html`)) return `${dir}/`;
  }
  return "";
}
