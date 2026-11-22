import { NextRequest, NextResponse } from "next/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { decryptSecret } from "@/lib/secrets";
import { matchesRemoteBuildIdentity } from "@/lib/remote-build-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "api://nexoraedge-remote-build";
const JWKS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));

const requestSchema = z.object({
  deploymentId: z.string().min(10).max(80).regex(/^[A-Za-z0-9_-]+$/),
});

/**
 * One-time environment handoff for the exact GitHub Actions job dispatched
 * by NexoraEdge. No bearer secret is placed in workflow inputs or logs.
 */
export async function POST(req: NextRequest) {
  const authorization = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match || match[1].length > 8192) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let claims;
  try {
    const verified = await jwtVerify(match[1], JWKS, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ["RS256"],
    });
    claims = verified.payload;
  } catch {
    return NextResponse.json({ error: "Invalid GitHub Actions identity token" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid deployment identifier" }, { status: 400 });
  }

  const db = getDb();
  const secret = await db.remoteBuildSecret.findUnique({
    where: { deploymentId: parsed.data.deploymentId },
  });
  if (!secret || secret.expiresAt.getTime() <= Date.now()) {
    return NextResponse.json({ error: "No active environment bundle for this deployment" }, { status: 404 });
  }
  if (secret.runId === null) {
    return NextResponse.json(
      { error: "Waiting for NexoraEdge to bind this workflow run" },
      { status: 425, headers: { "Retry-After": "2", "Cache-Control": "no-store" } }
    );
  }

  if (!matchesRemoteBuildIdentity(claims, secret)) {
    return NextResponse.json({ error: "GitHub Actions identity does not match this deployment" }, { status: 403 });
  }

  let environment: Record<string, string>;
  try {
    const decoded: unknown = JSON.parse(decryptSecret(secret.encryptedPayload));
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new Error("Invalid environment bundle");
    }
    environment = {};
    for (const [key, value] of Object.entries(decoded)) {
      if (
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
        /^(GITHUB_|RUNNER_|ACTIONS_)/i.test(key) ||
        ["NODE_OPTIONS", "HOME", "PATH", "__proto__", "constructor", "prototype"].includes(key) ||
        typeof value !== "string" ||
        value.includes("\0")
      ) {
        throw new Error("Invalid environment entry");
      }
      environment[key] = value;
    }
  } catch {
    return NextResponse.json({ error: "Could not decrypt the deployment environment" }, { status: 500 });
  }

  // Delete atomically after verification/decryption. Only one concurrent
  // request can receive the environment values.
  const consumed = await db.remoteBuildSecret.deleteMany({
    where: { id: secret.id, expiresAt: { gt: new Date() } },
  });
  if (consumed.count !== 1) {
    return NextResponse.json({ error: "Deployment environment was already consumed or expired" }, { status: 410 });
  }

  return NextResponse.json(
    { environment },
    { headers: { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" } }
  );
}
