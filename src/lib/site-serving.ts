import type { PrismaClient } from "@prisma/client";
import { getNeonStorageConfig, getNeonObject, isSiteObjectKeyForSite } from "@/lib/neon-storage";

function validVercelDeploymentUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !(url.hostname === "vercel.app" || url.hostname.endsWith(".vercel.app"))
    ) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Proxy a Nexora subdomain to the latest successful Vercel deployment.
 * The upstream is selected only from a deployment row owned by this site and
 * is restricted to HTTPS Vercel deployment hosts to prevent SSRF.
 */
export async function serveProviderSite(
  db: PrismaClient,
  siteId: string,
  parts: (string | undefined)[],
  requestUrl: string,
  siteName?: string
): Promise<Response> {
  const segments = parts.filter((part): part is string => Boolean(part));
  if (segments.some((part) =>
    part === "." || part === ".." || part.includes("/") ||
    part.includes("\\") || part.includes("\0")
  )) {
    return siteNotFound(siteName);
  }

  const deployment = await db.deployment.findFirst({
    where: { siteId, hostingProvider: "vercel", status: "SUCCESS", providerDeploymentUrl: { not: null } },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    select: { providerDeploymentUrl: true },
  });
  if (!deployment?.providerDeploymentUrl) {
    return new Response("The provider deployment is not ready.", { status: 503 });
  }

  const upstream = validVercelDeploymentUrl(deployment.providerDeploymentUrl);
  if (!upstream) {
    return new Response("The provider deployment URL is invalid.", { status: 502 });
  }

  const incoming = new URL(requestUrl);
  const encodedPath = segments.map(encodeURIComponent).join("/");
  upstream.pathname = encodedPath ? `/${encodedPath}` : "/";
  upstream.search = incoming.search;

  let response: Response;
  try {
    response = await fetch(upstream, {
      method: "GET",
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return new Response("The provider deployment could not be reached.", { status: 502 });
  }

  // Never follow a provider-controlled redirect to an arbitrary host.
  if (response.status >= 300 && response.status < 400) {
    return new Response("The provider deployment returned an unsupported redirect.", { status: 502 });
  }

  const headers = new Headers();
  for (const name of ["content-type", "etag", "last-modified"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("cache-control", "public, max-age=60");
  headers.set("x-served-by", "nexoraedge-provider-proxy");
  return new Response(response.body, { status: response.status, headers });
}

export function siteNotFound(siteName?: string): Response {
  const safeSiteName = siteName ? escapeHtml(siteName) : "";
  const message = safeSiteName
    ? `<h1>404</h1><p>Page not found on <strong>${safeSiteName}</strong>.</p>`
    : "<h1>404</h1><p>No site lives at this address.</p>";
  return new Response(
    `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center">${message}</div></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

/** Serve a file path (or index.html / 404.html fallbacks) from a site. */
export async function serveSiteFiles(db: PrismaClient, siteId: string, parts: (string | undefined)[], siteName?: string): Promise<Response> {
  const segments = parts.filter((part): part is string => Boolean(part));
  if (segments.some((part) =>
    part === "." || part === ".." || part.includes("/") ||
    part.includes("\\") || part.includes("\0")
  )) return siteNotFound(siteName);

  const candidates: string[] = [];
  if (segments.length === 0) candidates.push("index.html");
  else {
    const joined = segments.join("/");
    candidates.push(joined, `${joined}/index.html`, `${joined}.html`);
  }

  const storage = getNeonStorageConfig();
  const serveFile = async (file: { data: string; contentType: string; storageKey?: string | null }, status: number) => {
    try {
      let body: Uint8Array;
      if (file.storageKey) {
        if (!storage || !isSiteObjectKeyForSite(file.storageKey, siteId)) {
          return new Response("The site asset storage is not configured correctly.", { status: 503 });
        }
        body = await getNeonObject(storage, file.storageKey);
      } else {
        body = Buffer.from(file.data, "base64");
      }
      return new Response(Buffer.from(body), {
        status,
        headers: {
          "content-type": file.contentType,
          "cache-control": "public, max-age=120",
          "x-served-by": file.storageKey ? "nexoraedge-neon-storage" : "nexoraedge",
        },
      });
    } catch {
      return new Response("The site asset could not be retrieved.", { status: 502 });
    }
  };

  for (const candidate of candidates) {
    const file = await db.siteFile.findUnique({
      where: { siteId_path: { siteId, path: candidate } },
      select: { data: true, contentType: true, storageKey: true },
    });
    if (file) return serveFile(file, 200);
  }

  const custom404 = await db.siteFile.findUnique({
    where: { siteId_path: { siteId, path: "404.html" } },
    select: { data: true, contentType: true, storageKey: true },
  });
  if (custom404) return serveFile(custom404, 404);
  return siteNotFound(siteName);
}
