/* Container-site serving (phase 2): proxies browser traffic to the app's
   Fargate task through the ALB gateway, with scale-to-zero boot handling.

   - RUNNING → proxy (method/headers/body passthrough, WebSocket upgrade
     bridged via WebSocketPair).
   - STOPPED → bootSiteTask() (RunTask) + a wake-up page (auto-refresh).
   - STARTING → advanceBoot() (describe task, register IP) + wake-up page.

   The gateway is a single ALB; the `x-nexora-site` header selects the app's
   listener rule → target group. TLS terminates at the Cloudflare edge. */

import type { PrismaClient } from "@prisma/client";
import { AwsError } from "@/lib/aws";
import { bootSiteTask, SITE_HEADER } from "@/lib/fargate";
import { getRuntimeEnv } from "@/lib/runtime-env";

// WebSocket passthrough uses Workers-only APIs (WebSocketPair + 101 responses
// with a webSocket handle). On the AWS Node server there is no WebSocketPair —
// socket.io clients negotiate their polling fallback automatically. A Node
// `ws`-based passthrough is a follow-up.
const WS_PASSTHROUGH_SUPPORTED =
  typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair === "function";

export class ContainerError extends Error {}

function html(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "x-served-by": "nexoraedge" } });
}

export function wakeUpPage(siteName: string, detail?: string): Response {
  return html(
    503,
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>Waking up ${siteName}…</title></head>` +
      `<body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
      `<div style="text-align:center"><h1 style="font-weight:500">Waking up <strong>${siteName}</strong>…</h1>` +
      `<p style="color:#9fb0d0">The container is starting on NexoraEdge Fargate — this page refreshes automatically every 5 seconds.</p>` +
      `<p style="color:#69789c">Cold boots take about 30–60 seconds.${detail ? ` (${detail})` : ""}</p>` +
      `<div style="margin-top:1.2rem"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#22d3ee;animation:pulse 1.2s infinite"></span></div>` +
      `<style>@keyframes pulse{0%,100%{opacity:.3}50%{opacity:1}}</style></div></body></html>`
  );
}

function containerErrorPage(message: string): Response {
  return html(
    503,
    `<!doctype html><html><head><meta charset="utf-8"><title>Container unavailable</title></head>` +
      `<body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
      `<div style="text-align:center;max-width:36rem;padding:1rem"><h1 style="font-weight:500">Container unavailable</h1>` +
      `<p style="color:#9fb0d0">${message}</p>` +
      `<p style="color:#69789c">Check the site settings in your NexoraEdge dashboard and try again.</p></div></body></html>`
  );
}

function forwardHeaders(req: Request, siteId: string): Headers {
  const headers = new Headers(req.headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.set(SITE_HEADER, siteId);
  return headers;
}

function gatewayTarget(req: Request, siteId: string): string {
  const gateway = getRuntimeEnv("NEXORA_AWS_GATEWAY")?.replace(/\/$/, "");
  if (!gateway) throw new ContainerError("Container runtime is not bootstrapped — NEXORA_AWS_GATEWAY is missing.");
  const url = new URL(req.url);
  void siteId;
  return `${gateway}${url.pathname}${url.search}`;
}

/** Bridge a browser WebSocket upgrade to the app through the ALB. */
async function proxyWebSocket(req: Request, target: string, siteId: string): Promise<Response> {
  const headers = forwardHeaders(req, siteId);
  const upstream = await fetch(target, { headers, method: "GET" });
  if (!upstream.webSocket) {
    return html(502, "<h1>502</h1><p>WebSocket upstream handshake failed.</p>");
  }
  upstream.webSocket.accept();

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();

  upstream.webSocket.addEventListener("message", (event) => {
    try {
      server.send(event.data);
    } catch {
      // browser side already closed
    }
  });
  upstream.webSocket.addEventListener("close", () => {
    try {
      server.close();
    } catch {
      // already closed
    }
  });
  server.addEventListener("message", (event) => {
    try {
      upstream.webSocket?.send(event.data);
    } catch {
      // upstream already closed
    }
  });
  server.addEventListener("close", () => {
    try {
      upstream.webSocket?.close();
    } catch {
      // already closed
    }
  });

  return new Response(null, { status: 101, webSocket: client });
}

/** Proxy one HTTP request to the app via the ALB gateway. */
async function proxyContainerRequest(req: Request, siteId: string): Promise<Response> {
  // WebSocket passthrough is Workers-only (WebSocketPair). On the Node server
  // socket.io clients negotiate their polling fallback automatically — the
  // 101 upgrade path is only entered when WS passthrough is supported.
  if (req.headers.get("upgrade")?.toLowerCase() === "websocket" && !WS_PASSTHROUGH_SUPPORTED) {
    return html(
      501,
      `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0"><div style="text-align:center"><h1>501</h1><p>WebSocket upgrades are not enabled on this server — the app's realtime features fall back to polling.</p></div></body></html>`
    );
  }
  const target = gatewayTarget(req, siteId);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await req.arrayBuffer() : undefined;
  const upstream = await fetch(target, {
    method: req.method,
    headers: forwardHeaders(req, siteId),
    body,
    redirect: "manual",
  });
  const headers = new Headers(upstream.headers);
  headers.delete("transfer-encoding");
  headers.delete("connection");
  headers.set("x-served-by", "nexoraedge-fargate");
  return new Response(upstream.body, { status: upstream.status, headers });
}

/**
 * Serve a CONTAINER site: boot-on-request with a wake page, proxy when
 * running. Throws ContainerError/AwsError messages surface as a 503 page.
 */
export async function serveContainerSite(db: PrismaClient, req: Request, siteId: string, siteName: string): Promise<Response> {
  try {
    const boot = await bootSiteTask(db, siteId);
    if (boot.state === "RUNNING") {
      return await proxyContainerRequest(req, siteId);
    }
    return wakeUpPage(siteName, boot.detail);
  } catch (error) {
    const message = error instanceof ContainerError || error instanceof AwsError ? error.message : "The container could not be reached.";
    return containerErrorPage(message);
  }
}
