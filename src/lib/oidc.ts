/* GitHub Actions OIDC token verification — Workers-safe, dependency-free.

   The OCI build workflow authenticates its result callback with an OIDC token
   minted by GitHub (workflow job `permissions: id-token: write`). We verify
   RS256 against GitHub's published JWKS and bind every security-relevant claim
   to the deployment being updated:

   - iss / aud        → issued by GitHub for *our* audience
   - repository       → the exact repo the deployment points at
   - sha              → the exact commit the deployment pinned
   - job_workflow_ref → the callback was produced by OUR workflow file in that
                        repo (not an unrelated workflow that happens to share
                        the audience)

   A forged or replayed callback fails all of these; tokens are short-lived
   (~5 minutes) and minted only inside the job that built the image. */

const OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = `${OIDC_ISSUER}/.well-known/jwks`;
const JWKS_CACHE_MS = 10 * 60 * 1000;
const CLOCK_SKEW_S = 60;

export class OidcError extends Error {}

export interface GitHubOidcClaims {
  sub: string;
  aud: string;
  iss: string;
  exp: number;
  repository: string;
  repository_owner: string;
  sha: string;
  ref: string;
  run_id: string;
  run_number: string;
  run_attempt: string;
  job_workflow_ref: string;
  [claim: string]: unknown;
}

export interface ExpectedOidc {
  /** The audience the platform passes to the workflow as an input. */
  audience: string;
  /** "owner/repo", compared case-insensitively (GitHub lowercases it). */
  repository: string;
  /** The commit sha the deployment pinned. */
  commitSha: string;
  /** Workflow file name the callback must originate from, e.g. "nexora-oci-build.yml". */
  workflow: string;
}

interface JwtParts {
  header: { alg: string; kid: string; typ?: string };
  payload: GitHubOidcClaims;
  signingInput: string;
  signature: Uint8Array;
}

/* ---------- JWKS cache (per isolate, refreshed on kid miss) ---------- */

let jwksCache: { keys: Map<string, JsonWebKey>; fetchedAt: number } | null = null;

async function fetchJwks(): Promise<Map<string, JsonWebKey>> {
  const res = await fetch(JWKS_URL, {
    headers: { "User-Agent": "NexoraEdge-OIDC" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new OidcError(`Could not fetch GitHub's signing keys (HTTP ${res.status})`);
  const jwks = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = new Map<string, JsonWebKey>();
  for (const key of jwks.keys ?? []) if (key.kid) keys.set(key.kid, key);
  if (keys.size === 0) throw new OidcError("GitHub's JWKS response contained no usable keys");
  return keys;
}

async function jwkFor(kid: string): Promise<JsonWebKey> {
  const now = Date.now();
  let keys = jwksCache && now - jwksCache.fetchedAt < JWKS_CACHE_MS ? jwksCache.keys : null;

  if (!keys) {
    keys = await fetchJwks();
    jwksCache = { keys, fetchedAt: now };
  }

  const hit = keys.get(kid);
  if (hit) return hit;

  // Unknown kid — GitHub may have rotated keys; force one refresh.
  keys = await fetchJwks();
  jwksCache = { keys, fetchedAt: now };
  const rotated = keys.get(kid);
  if (!rotated) throw new OidcError("Token was signed with a key GitHub does not publish (unknown kid)");
  return rotated;
}

/* ---------- token parsing + verification ---------- */

function b64urlToBytes(segment: string): Uint8Array {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function parseToken(token: string): JwtParts {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OidcError("Malformed OIDC token (expected a three-part JWT)");

  let header: JwtParts["header"];
  let payload: GitHubOidcClaims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    throw new OidcError("Malformed OIDC token (header/payload are not valid JSON)");
  }
  if (!header || typeof header.alg !== "string" || typeof header.kid !== "string") {
    throw new OidcError("Malformed OIDC token (missing alg/kid header)");
  }
  return {
    header,
    payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: b64urlToBytes(parts[2]),
  };
}

async function verifySignature(token: string): Promise<JwtParts> {
  const parts = parseToken(token);
  if (parts.header.alg !== "RS256") {
    throw new OidcError(`Unsupported OIDC signing algorithm "${parts.header.alg}" (RS256 required)`);
  }
  const jwk = await jwkFor(parts.header.kid);
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    parts.signature as unknown as ArrayBuffer,
    new TextEncoder().encode(parts.signingInput)
  );
  if (!ok) throw new OidcError("OIDC token signature verification failed");
  return parts;
}

function requireClaim(payload: GitHubOidcClaims, name: string): string {
  const value = payload[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new OidcError(`OIDC token is missing the "${name}" claim`);
  }
  return value;
}

/**
 * Verify an `Authorization: Bearer <jwt>` header against the deployment's
 * identity. Returns the verified claims (useful for logging run ids) or
 * throws OidcError with a message that is safe to log.
 */
export async function verifyGitHubOidc(authHeader: string | null, expected: ExpectedOidc): Promise<GitHubOidcClaims> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new OidcError("Missing bearer token — the caller must present a GitHub Actions OIDC token");
  }
  const parts = await verifySignature(authHeader.slice("Bearer ".length).trim());
  const payload = parts.payload;

  const nowS = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || nowS > payload.exp + CLOCK_SKEW_S) {
    throw new OidcError("OIDC token has expired");
  }

  if (payload.iss !== OIDC_ISSUER) throw new OidcError(`OIDC token issuer "${payload.iss}" is not GitHub Actions`);
  if (payload.aud !== expected.audience) throw new OidcError("OIDC token audience does not match this deployment");

  const repository = requireClaim(payload, "repository");
  if (repository.toLowerCase() !== expected.repository.toLowerCase()) {
    throw new OidcError(`OIDC token was issued for repository "${repository}"`);
  }

  const sha = requireClaim(payload, "sha");
  if (sha !== expected.commitSha) {
    throw new OidcError("OIDC token was issued for a different commit than this deployment");
  }

  const jobWorkflowRef = requireClaim(payload, "job_workflow_ref");
  const workflowPrefix = `${expected.repository.toLowerCase()}/.github/workflows/${expected.workflow}@`;
  if (!jobWorkflowRef.toLowerCase().startsWith(workflowPrefix)) {
    throw new OidcError("OIDC token was not issued by this deployment's build workflow");
  }

  return payload;
}
