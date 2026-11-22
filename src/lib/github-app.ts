/* GitHub App integration — the platform's own GitHub App, provisioned
   automatically through GitHub's documented MANIFEST FLOW, giving customers
   a Vercel-style experience: one click, no personal access tokens.

   ── GitHub standard flow (docs.github.com: "Registering a GitHub App from
      a manifest" + "Installing your GitHub App") ──────────────────────────

   CREATE  The dashboard's Install button POSTs a manifest (form field
           `manifest`) to github.com/settings/apps/new — GitHub shows a
           pre-filled creation page; one click on "Create GitHub App" and
           GitHub redirects back to redirect_url with a temporary `code`.
   EXCHANGE  The callback exchanges that code at
           POST /app-manifests/{code}/conversions and receives the full
           credentials (App ID, slug, private key) — stored in the application database.
   INSTALL  The user opens the app's page on GitHub (owner settings —
           github.com/settings/apps/<slug>) and clicks "Install App",
           choosing repositories. GitHub then redirects to the app's
           setup_url = our callback, which records the installation
           (bound by install-state, config creator, or account match).
   USE  Installation tokens (1 h, RS256 App JWT exchange) power repo
           listing, workflow installation and dispatch — everything
           the PAT used to.

   Never link github.com/apps/<slug> public pages: they 404 for apps that
   are not publicly listed. Owner settings pages and our own routes only.
   ─────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { getRuntimeEnv } from "@/lib/runtime-env";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "@/lib/secrets";

export class GithubAppError extends Error {}

export interface GithubAppConfig {
  appId: string;
  slug: string;
  pem: string;
  createdBy: string | null;
}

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

const USER_AGENT = "NexoraEdge-Deploy";
const GH_JSON = "application/vnd.github+json";

/* ══════════════════ 1. CONFIG (database singleton) ══════════════════ */

export async function getAppConfig(db: PrismaClient): Promise<GithubAppConfig | null> {
  const row = await db.githubAppConfig.findFirst().catch(() => null);
  if (!row) return null;
  if (!isEncryptedSecret(row.pem)) {
    await db.githubAppConfig.updateMany({
      where: { id: row.id },
      data: {
        pem: encryptSecret(row.pem),
        ...(row.clientSecret && !isEncryptedSecret(row.clientSecret) ? { clientSecret: encryptSecret(row.clientSecret) } : {}),
        ...(row.webhookSecret && !isEncryptedSecret(row.webhookSecret) ? { webhookSecret: encryptSecret(row.webhookSecret) } : {}),
      },
    }).catch(() => undefined);
  }
  return { appId: row.appId, slug: row.slug, pem: decryptSecret(row.pem), createdBy: row.createdBy ?? null };
}

export async function appConfigured(db: PrismaClient): Promise<boolean> {
  return (await getAppConfig(db)) !== null;
}

/** True when the stored credentials still authenticate against GitHub. */
export async function isAppAlive(db: PrismaClient): Promise<boolean> {
  const config = await getAppConfig(db);
  if (!config) return false;
  try {
    const jwt = await appJwt(config);
    const res = await fetch("https://api.github.com/app", {
      headers: { Authorization: `Bearer ${jwt}`, Accept: GH_JSON, "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Remove a dead app's credentials and installation bindings (self-heal). */
export async function deleteStaleApp(db: PrismaClient): Promise<void> {
  await db.githubAppConfig.deleteMany({});
  await db.githubInstallation.deleteMany({});
  tokenCache.clear();
}

/* ══════════════════ 2. CRYPTO: PEM → JWT ══════════════════ */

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
    throw new GithubAppError("The GitHub App private key is not valid base64 — recreate the app.");
  }
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  return { der, isPkcs1 };
}

/** Wrap PKCS#1 RSAPrivateKey DER into PKCS#8 PrivateKeyInfo (WebCrypto format). */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const contentLen = 3 + 15 + 4 + pkcs1.length;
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

function b64urlBytes(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let cachedKey: { key: CryptoKey; pem: string } | null = null;

async function appSigningKey(config: GithubAppConfig): Promise<CryptoKey> {
  if (cachedKey && cachedKey.pem === config.pem) return cachedKey.key;
  const { der, isPkcs1 } = pemToDer(config.pem);
  const pkcs8 = isPkcs1 ? pkcs1ToPkcs8(der) : der;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("pkcs8", pkcs8 as unknown as ArrayBuffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    throw new GithubAppError("The GitHub App private key could not be parsed — recreate the app via the Install button.");
  }
  cachedKey = { key, pem: config.pem };
  return key;
}

/** RS256 App JWT (iss = app id, ~8 min validity) — cached per isolate.
    RSA signing is CPU-heavy (serverless runtimes may impose strict CPU limits),
    so we sign once per ~8 minutes and reuse the token for every call. */
let cachedJwt: { jwt: string; expiresAt: number } | null = null;

export async function appJwt(config: GithubAppConfig): Promise<string> {
  if (cachedJwt && Date.now() < cachedJwt.expiresAt) return cachedJwt.jwt;
  const key = await appSigningKey(config);
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson({ iat: now - 60, exp: now + 480, iss: config.appId })}`;
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    new TextEncoder().encode(signingInput) as unknown as ArrayBuffer
  );
  const jwt = `${signingInput}.${b64urlBytes(new Uint8Array(signature))}`;
  cachedJwt = { jwt, expiresAt: Date.now() + 7.5 * 60 * 1000 };
  return jwt;
}

function b64urlJson(value: unknown): string {
  return b64urlBytes(new TextEncoder().encode(JSON.stringify(value)));
}

/* ══════════════════ 3. MANIFEST FLOW (create the app) ══════════════════ */

/** The manifest GitHub's creation page reads (POSTed form field `manifest`). */
export function buildManifest(userId: string, origin: string): Record<string, unknown> {
  const callback = `${origin}/api/github/app/callback`;
  return {
    // App names are globally unique on GitHub — a short random suffix avoids
    // collisions; the user can still edit the name on the creation page.
    name: `NexoraEdge-${Math.random().toString(36).slice(2, 6)}`,
    url: origin,
    hook_attributes: { url: callback, active: false },
    redirect_url: `${callback}?uid=${encodeURIComponent(userId)}`,
    callback_urls: [callback],
    setup_url: callback, // post-install redirect comes through the recorder
    public: false,
    // Contents and Actions write permissions install and dispatch build workflows.
    default_permissions: { contents: "write", actions: "write" },
    default_events: [],
  };
}

/**
 * The handoff page GitHub's flow requires: the manifest must arrive as a
 * POSTed form field, so we render an auto-submitting form (Probot pattern)
 * with the CSRF state in the action URL.
 */
export function installFormHtml(manifest: Record<string, unknown>, state: string): string {
  const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Creating the NexoraEdge GitHub App…</title></head>` +
    `<body style="font-family:Arial,sans-serif;background:#090d18;color:#e8edf8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
    `<div style="text-align:center"><h1 style="font-weight:500">Creating the NexoraEdge GitHub App…</h1>` +
    `<p style="color:#9fb0d0">Redirecting to GitHub — click Continue below if nothing happens.</p>` +
    `<form action="https://github.com/settings/apps/new?state=${encodeURIComponent(state)}" method="post" id="manifest-form">` +
    `<input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest))}">` +
    `<noscript><button type="submit" style="padding:10px 20px;background:#8b5cf6;color:#fff;border:0;border-radius:8px;font-size:15px">Continue to GitHub</button></noscript>` +
    `</form></div>` +
    `<script>document.getElementById("manifest-form").submit();</script></body></html>`;
}

/** Exchange the temporary code for the app credentials; store them (singleton). */
export async function convertManifestCode(db: PrismaClient, code: string, createdBy?: string): Promise<{ slug: string }> {
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
      method: "POST",
      headers: { Accept: GH_JSON, "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new GithubAppError("Could not reach api.github.com to create the app — try again.");
  }
  if (!res.ok) throw new GithubAppError(`GitHub refused the app creation (HTTP ${res.status}) — the code may be expired; click Install again.`);
  const app = (await res.json()) as {
    id: number;
    slug: string;
    pem: string;
    client_id?: string;
    client_secret?: string;
    webhook_secret?: string;
  };
  if (!app.id || !app.slug || !app.pem) throw new GithubAppError("GitHub returned incomplete app credentials — recreate the app.");

  const data = {
    appId: String(app.id),
    slug: app.slug,
    pem: encryptSecret(app.pem),
    clientId: app.client_id ?? null,
    clientSecret: app.client_secret ? encryptSecret(app.client_secret) : null,
    webhookSecret: app.webhook_secret ? encryptSecret(app.webhook_secret) : null,
    createdBy: createdBy ?? null,
  };
  const existing = await db.githubAppConfig.findFirst();
  if (existing) {
    await db.githubAppConfig.update({ where: { id: existing.id }, data });
  } else {
    await db.githubAppConfig.create({ data });
  }
  return { slug: app.slug };
}

/* ══════════════════ 4. INSTALLATION TOKENS ══════════════════ */

interface CachedToken {
  token: string;
  expiresAt: number;
}
const tokenCache = new Map<string, CachedToken>();

/** Exchange the App JWT for a 1-hour installation access token (cached). */
export async function installationToken(db: PrismaClient, installationId: string): Promise<string> {
  const cached = tokenCache.get(installationId);
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  const config = await getAppConfig(db);
  if (!config) throw new GithubAppError("The GitHub App is not set up yet — click Install to create it.");
  const jwt = await appJwt(config);

  let res: Response;
  try {
    res = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, Accept: GH_JSON, "User-Agent": USER_AGENT, "X-GitHub-Api-Version": "2022-11-28" },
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

/** Resolve the installation token for a Nexora user (or null when not installed). */
export async function getAppInstallationTokenForUser(db: PrismaClient, userId: string): Promise<string | null> {
  try {
    const installation = await db.githubInstallation.findUnique({ where: { userId }, select: { installationId: true } });
    if (!installation) return null;
    if (!(await appConfigured(db))) return null;
    return await installationToken(db, installation.installationId);
  } catch (error) {
    if (error instanceof GithubAppError) throw error;
    return null;
  }
}

/* ══════════════════ 5. INSTALLATION RECORDING (auto-bind) ══════════════════ */

/** Installation details (account login) via the App JWT. */
export async function getInstallationAccount(db: PrismaClient, installationId: string): Promise<string> {
  const config = await getAppConfig(db);
  if (!config) throw new GithubAppError("The GitHub App is not set up yet.");
  const jwt = await appJwt(config);
  const res = await fetch(`https://api.github.com/app/installations/${installationId}`, {
    headers: { Authorization: `Bearer ${jwt}`, Accept: GH_JSON, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new GithubAppError(`Could not read the installation details (HTTP ${res.status}).`);
  const data = (await res.json()) as { account?: { login?: string } };
  return data.account?.login ?? "unknown";
}

/**
 * Auto-bind: find an installation of our App whose account matches the
 * GitHub login the user connected (GithubToken.ghUser) and record it. Covers
 * installs and repo-access changes made on GitHub without a state-bound
 * redirect (the Configure page does not redirect back to us).
 */
export async function findAndRecordInstallationForUser(db: PrismaClient, userId: string): Promise<boolean> {
  try {
    const config = await getAppConfig(db);
    if (!config) return false;
    const tokenRow = await db.githubToken.findUnique({ where: { userId }, select: { ghUser: true } });
    if (!tokenRow?.ghUser) return false;

    const jwt = await appJwt(config);
    const res = await fetch("https://api.github.com/app/installations?per_page=100", {
      headers: { Authorization: `Bearer ${jwt}`, Accept: GH_JSON, "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as Array<{ id: number; account?: { login?: string } }>;
    const match = (data ?? []).find((i) => (i.account?.login ?? "").toLowerCase() === tokenRow.ghUser.toLowerCase());
    if (!match) return false;

    await db.githubInstallation.upsert({
      where: { userId },
      create: { userId, installationId: String(match.id), accountLogin: match.account?.login ?? tokenRow.ghUser },
      update: { installationId: String(match.id), accountLogin: match.account?.login ?? tokenRow.ghUser },
    });
    return true;
  } catch {
    return false;
  }
}

/* ══════════════════ 6. REPOS (from the installation) ══════════════════ */

export async function listInstallationRepos(installationToken: string): Promise<GhRepo[]> {
  const res = await fetch("https://api.github.com/installation/repositories?per_page=100&sort=pushed", {
    headers: { Authorization: `Bearer ${installationToken}`, Accept: GH_JSON, "User-Agent": USER_AGENT },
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

/* ══════════════════ 7. INSTALL-FLOW STATE (HMAC, 15 min) ══════════════════ */

function b64urlJsonRaw(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecodeRaw(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
}

async function hmac(payload: string): Promise<string> {
  const secret = getRuntimeEnv("AUTH_SECRET");
  if (!secret) throw new Error("AUTH_SECRET must be configured before GitHub App setup.");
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

/** Signed state binding a GitHub App install to a Nexora user (15 min). */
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
