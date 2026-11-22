/* Shared static-site serving: one implementation used by both the subdomain
   route (/s/<subdomain>) and the custom-domain route (/s/by-host/<host>). */

import type { PrismaClient } from "@prisma/client";

type Db = PrismaClient;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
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

/** Serve a file path (or index.html / 404.html fallbacks) from a site. */
export async function serveSiteFiles(db: Db, siteId: string, parts: (string | undefined)[], siteName?: string): Promise<Response> {
  // Next.js route params are already decoded. Do not decode a second time:
  // that can throw on literal percent characters or turn encoded separators
  // into path traversal. Reject separators and dot segments at this boundary.
  const segments = (parts.filter(Boolean) as string[]);
  if (segments.some((part) =>
    part === "." ||
    part === ".." ||
    part.includes("/") ||
    part.includes("\\") ||
    part.includes("\0")
  )) {
    return siteNotFound(siteName);
  }

  const candidates: string[] = [];
  if (segments.length === 0) {
    candidates.push("index.html");
  } else {
    const joined = segments.join("/");
    candidates.push(joined, `${joined}/index.html`, `${joined}.html`);
  }

  for (const candidate of candidates) {
    const file = await db.siteFile.findUnique({
      where: { siteId_path: { siteId, path: candidate } },
      select: { data: true, contentType: true },
    });
    if (file) {
      const bytes = Buffer.from(file.data, "base64");
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "cache-control": "public, max-age=120",
          "x-served-by": "nexoraedge",
        },
      });
    }
  }

  const custom404 = await db.siteFile.findUnique({
    where: { siteId_path: { siteId, path: "404.html" } },
    select: { data: true, contentType: true },
  });
  if (custom404) {
    return new Response(Buffer.from(custom404.data, "base64"), {
      status: 404,
      headers: { "content-type": custom404.contentType, "cache-control": "public, max-age=120" },
    });
  }
  return siteNotFound(siteName);
}
