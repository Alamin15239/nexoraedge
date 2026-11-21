/* GitHub App integration (Vercel-style "Install → pick repos → deploy").

   The platform owner registers ONE GitHub App; customers just click
   "Install" on GitHub — no personal access tokens, no scope confusion.

   Auth model:
   - App JWT (RS256, iss = app id, 10 min) signs installation-token requests.
   - Installation tokens (1 h, scoped to the installed repos + the App's
     permissions: Contents RW, Actions RW, Packages R) drive everything the
     PAT used to: repo listing, branch listing, workflow install/dispatch.
   - The private key is PKCS#1 PEM (GitHub's format); WebCrypto needs PKCS#8,
     so we do the small ASN.1 wrap ourselves — no crypto dependencies.

   Secrets: GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY. */

import type { PrismaClient } from "@prisma/client";
import { getRuntimeEnv } from "@/lib/runtime-env";

export class GithubAppError extends Error {}

export interface GhRepo {
  name: string;
  fullName: string;
  isPrivate: boolean;
  description: string | null;
  language: string | null;
  stars: number;
  fork: boolean;
  defaultBranch: string;
  pushedAt: string | null;
}

/* ---------- configuration ---------- */

export function appConfigured(): boolean {
  return Boolean(
    getRuntimeEnv("GITHUB_APP_ID")?.trim() &&
    getRuntimeEnv("GITHUB_APP_SLUG")?.trim() &&
    getRuntimeEnv("GITHUB_APP_PRIVATE_KEY")?.trim()
  );
}

function appId(): string {
  const id = getRuntimeEnv("GITHUB_APP_ID")?.trim();
  if (!id) throw new GithubAppError("GITHUB_APP_ID is not configured on the platform.");
  return id;
}

export function appSlug(): string {
  const slug = getRuntimeEnv("GITHUB_APP_SLUG")?.trim();
  if (!slug) throw new GithubAppError("GITHUB_APP_SLUG is not configured on the platform.");
  return slug;
}

function privateKeyPem(): string {
  const pem = getRuntimeEnv("GITHUB_APP_PRIVATE_KEY")?.trim();
  if (!pem) throw new GithubAppError("GITHUB_APP_PRIVATE_KEY is not configured on the platform.");
  return pem;
}

/* ---------- PEM / DER handling ---------- */

function pemToDer(pem: string): { der: Uint8Array; isPkcs1: boolean } {
  const body = pem
    .replace(/-----BEGIN (RSA )?PRIVATE KEY-----/, "")
    .replace(/-----END (RSA )?PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  let der: Uint8Array;
  try {
    const bin = atob(body);
    der = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
  } catch {
    throw new GithubAppError("The GitHub App private key is not valid base64 — re-download the .pem file.");
  }
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  return { der, isPkcs1 };
}

/** Wrap a PKCS#1 RSAPrivateKey DER blob into a PKCS#8 PrivateKeyInfo. */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const contentLen = 3 /* 02 01 00 */ + 15 /* algid */ + 4 /* 04 82 LL LL */ + pkcs1.length;
  const header = new Uint8Array([
    0x30, 0x82, (contentLen >> 8) & 0xff, contentLen & 0xff,
    0x02, 0x01, 0x00,
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
    0x04, 0x82, (pkcs1.length >> 8) & 0xff, pkcs1.length & 0xff,
  ]);
  const out = new Uint8Array(header.length + pkcs1.length);
  out.set(header, 0);
  out.set(pkcs1, header.length);
  return out;
}

let cachedKey: { key: CryptoKey; expiresAt: number } | null = null;

async function appSigningKey(): Promise<CryptoKey> {
  if (cachedKey && Date.now() < cachedKey.expiresAt) return cachedKey.key;
  const { der, isPkcs1 } = pemToDer(privateKeyPem());
  const pkcs8 = isPkcs1 ? pkcs1ToPkcs8(der) : der;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("pkcs8", pkcs8 as unknown as ArrayBuffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    throw new GithubAppError("The GitHub App private key could not be parsed — make sure GITHUB_APP_PRIVATE_KEY contains the full .pem contents.");
  }
  cachedKey = { key, expiresAt: Date.now() + 10 * 60 * 1000 };
  return key;
}

function b64urlBytes(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlJson(value: unknown): string {
  return b64urlBytes(new TextEncoder().encode(JSON.stringify(value)));
}

/** RS256 App JWT (iss = app id, ~9 min validity) for installation APIs. */
export async function appJwt(): Promise<string> {
  const key = await appSigningKey();
  const id = appId();
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson({ iat: now - 60, exp: now + 480, iss: id })}`;
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    new TextEncoder().encode(signingInput) as unknown as ArrayBuffer
  );
  return `${signingInput}.${b64urlBytes(new Uint8Array(signature))}`;
}

/* ---------- installation tokens ---------- */

interface CachedToken {
  token: string;
  expiresAt: number;
}
const tokenCache = new Map<string, CachedToken>();

export async function installationToken(installationId: string): Promise<string> {
  const cached = tokenCache.get(installationId);
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  const jwt = await appJwt();
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "NexoraEdge-Deploy",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new GithubAppError("Could not reach api.github.com for an installation token — try again.");
  }
  if (res.status === 404) throw new GithubAppError("The GitHub App installation no longer exists — reinstall the NexoraEdge GitHub App.");
  if (!res.ok) throw new GithubAppError(`GitHub refused the installation token (HTTP ${res.status}).`);
  const data = (await res.json()) as { token?: string; expires_at?: string };
  if (!data.token) throw new GithubAppError("GitHub did not return an installation token.");

  const expiresAt = data.expires_at ? Date.parse(data.expires_at) - 60_000 : Date.now() + 50 * 60 * 1000;
  tokenCache.set(installationId, { token: data.token, expiresAt });
  return data.token;
}

/** Resolve the installation token for a Nexora user (or null when not installed/configured). */
export async function getAppInstallationTokenForUser(db: PrismaClient, userId: string): Promise<string | null> {
  try {
    const installation = await db.githubInstallation.findUnique({ where: { userId }, select: { installationId: true } });
    if (!installation) return null;
    if (!appConfigured()) return null;
    return await installationToken(installation.installationId);
  } catch (error) {
    if (error instanceof GithubAppError) throw error;
    return null;
  }
}

/* ---------- repo listing ---------- */

export async function listInstallationRepos(installationToken: string): Promise<GhRepo[]> {
  const res = await fetch("https://api.github.com/installation/repositories?per_page=100&sort=pushed", {
    headers: {
      Authorization: `Bearer ${installationToken}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "NexoraEdge-Deploy",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new GithubAppError(`GitHub refused the repository list (HTTP ${res.status}).`);
  const data = (await res.json()) as {
    repositories?: Array<{
      name: string;
      full_name: string;
      private: boolean;
      description: string | null;
      language: string | null;
      stargazers_count: number;
      fork: boolean;
      default_branch: string;
      pushed_at: string | null;
    }>;
  };
  return (data.repositories ?? []).map((r) => ({
    name: r.name,
    fullName: r.full_name,
    isPrivate: r.private,
    description: r.description,
    language: r.language,
    stars: r.stargazers_count,
    fork: r.fork,
    defaultBranch: r.default_branch,
    pushedAt: r.pushed_at,
  }));
}

/** Installation details (account login) via the App JWT. */
export async function getInstallationAccount(installationId: string): Promise<string> {
  const jwt = await appJwt();
  const res = await fetch(`https://api.github.com/app/installations/${installationId}`, {
    headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "User-Agent": "NexoraEdge-Deploy" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new GithubAppError(`Could not read the installation details (HTTP ${res.status}).`);
  const data = (await res.json()) as { account?: { login?: string } };
  return data.account?.login ?? "unknown";
}

/* ---------- install-flow state (HMAC-signed, 15 min) ---------- */

function b64urlJsonRaw(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecodeRaw(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.replace(/-/g, "+").replace(/_/g, "/").length % 4)) % 4);
  return atob(padded);
}

async function hmac(payload: string): Promise<string> {
  const secret = getRuntimeEnv("AUTH_SECRET") ?? "nexora-local-development-secret";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret) as unknown as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return b64urlBytes(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload) as unknown as ArrayBuffer)));
}

const STATE_TTL_MS = 15 * 60 * 1000;

/** Signed state linking a GitHub App install to a Nexora user (15 min). */
export async function createInstallState(userId: string): Promise<string> {
  const payload = b64urlJsonRaw(JSON.stringify({ u: userId, e: Date.now() + STATE_TTL_MS, k: "app-install" }));
  return `${payload}.${await hmac(payload)}`;
}

/** Verify install-flow state; returns the userId or null when invalid/expired. */
export async function verifyInstallState(state: string | null): Promise<string | null> {
  if (!state || !state.includes(".")) return null;
  const [payload, signature] = state.split(".");
  if (!payload || !signature) return null;
  if ((await hmac(payload)) !== signature) return null;
  try {
    const data = JSON.parse(b64urlDecodeRaw(payload)) as { u?: string; e?: number; k?: string };
    if (data.k !== "app-install" || typeof data.u !== "string" || typeof data.e !== "number") return null;
    if (Date.now() > data.e) return null;
    return data.u;
  } catch {
    return null;
  }
}
