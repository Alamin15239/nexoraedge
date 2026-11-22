/* GitHub API client for the deploy pipeline (Workers-safe: plain fetch only).
   Token precedence: per-user PAT stored in the application database → optional server-side
   GITHUB_TOKEN runtime variable → anonymous (60 req/hour per IP).

   Never returns or logs token values. */

import type { PrismaClient } from "@prisma/client";
import { getRuntimeEnv } from "@/lib/runtime-env";
import { getAppInstallationTokenForUser } from "@/lib/github-app";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "@/lib/secrets";

const GH_API = "https://api.github.com";

export class GhError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "GhError";
  }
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

export interface GhCommit {
  sha: string;
  message: string;
}

export interface GhAccount {
  login: string;
  hasPrivateAccess: boolean;
}

function headers(token: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "User-Agent": "NexoraEdge-Deploy",
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const effective = token ?? getRuntimeEnv("GITHUB_TOKEN") ?? null;
  if (effective) h.Authorization = `Bearer ${effective}`;
  return h;
}

async function ghFetch(path: string, token: string | null, ms = 12000): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${GH_API}${path}`, {
      headers: headers(token),
      signal: AbortSignal.timeout(ms),
      redirect: "follow",
    });
  } catch {
    throw new GhError("Could not reach github.com — check your network and try again", 503);
  }
  if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
    throw new GhError(
      "GitHub API rate limit reached — anonymous requests share 60/hour across this platform's IP, so they run out fast. Click Connect under “Personal access token” to save a token (5,000 requests/hour), or wait about an hour and retry.",
      429
    );
  }
  return res;
}

async function ghJson<T>(path: string, token: string | null, ms?: number): Promise<T> {
  const res = await ghFetch(path, token, ms);
  if (!res.ok) {
    if (res.status === 404) throw new GhError("Not found on GitHub (404)", 404);
    if (res.status === 401) throw new GhError("GitHub rejected the saved token (401) — reconnect your account", 401);
    throw new GhError(`GitHub API returned ${res.status}`, res.status);
  }
  return (await res.json()) as T;
}

/** Fetch the raw response (for binary downloads that need a token). */
export async function ghRaw(url: string, token: string | null, ms = 25000): Promise<Response> {
  return fetch(url, { headers: headers(token), signal: AbortSignal.timeout(ms), redirect: "follow" });
}

/**
 * The single GitHub-token resolver: GitHub App installation token first
 * (Vercel-style flow), saved PAT as fallback. Everything downstream — repo
 * listing, branches, workflow install/dispatch, pipelines — flows through
 * this, so the App integration upgrades every call site automatically.
 */
export async function getUserToken(db: PrismaClient, userId: string): Promise<string | null> {
  try {
    const appToken = await getAppInstallationTokenForUser(db, userId);
    if (appToken) return appToken;
  } catch {
    // App configured but unhealthy (bad key, revoked install) — the saved
    // PAT (if any) still works.
  }
  const row = await db.githubToken.findUnique({ where: { userId } }).catch(() => null);
  if (!row?.token) return null;
  if (!isEncryptedSecret(row.token)) {
    await db.githubToken.updateMany({ where: { userId }, data: { token: encryptSecret(row.token) } }).catch(() => undefined);
  }
  return decryptSecret(row.token);
}

/** Validate a token via GET /user and return the account it belongs to. */
export async function validateToken(token: string): Promise<GhAccount> {
  const res = await ghFetch("/user", token);
  if (res.status === 401) throw new GhError("That token was rejected by GitHub — check the value and scopes", 401);
  if (!res.ok) throw new GhError(`GitHub API returned ${res.status} while validating the token`, res.status);
  const user = (await res.json()) as { login?: string };
  if (!user.login) throw new GhError("GitHub did not return an account for this token", 502);
  return { login: user.login, hasPrivateAccess: true };
}

/**
 * Sanity-check a GitHub username before hitting the API.
 * The most common mistake is typing an email address — GitHub usernames
 * never contain "@". Returns a user-friendly problem message, or null if OK.
 */
export function usernameProblem(username: string): string | null {
  const u = username.trim();
  if (!u) return "Enter your GitHub username";
  if (u.includes("@")) {
    return `"${u}" looks like an email address — GitHub usernames never contain "@". Use the name in github.com/<username> (e.g. torvalds). You can find yours on your GitHub profile page.`;
  }
  if (/\s/.test(u)) return "GitHub usernames cannot contain spaces";
  if (u.length > 39) return "GitHub usernames are at most 39 characters";
  return null;
}

/** Validate a username exists (public profile). A token raises the shared
    anonymous rate limit to a per-account 5,000/hour — pass one when available. */
export async function validateUsername(username: string, token?: string | null): Promise<GhAccount> {
  const problem = usernameProblem(username);
  if (problem) throw new GhError(problem, 400);
  const res = await ghFetch(`/users/${encodeURIComponent(username)}`, token ?? null);
  if (res.status === 404) {
    throw new GhError(
      `GitHub user "${username}" not found — check the spelling (usernames are the name after github.com/, not your email)`,
      404
    );
  }
  if (!res.ok) throw new GhError(`GitHub API returned ${res.status} while looking up "${username}"`, res.status);
  const user = (await res.json()) as { login?: string };
  if (!user.login) throw new GhError(`GitHub did not return a profile for "${username}"`, 502);
  return { login: user.login, hasPrivateAccess: false };
}

interface ApiRepo {
  name: string;
  full_name: string;
  private: boolean;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  fork: boolean;
  default_branch: string;
  pushed_at: string | null;
}

function mapRepo(r: ApiRepo): GhRepo {
  return {
    name: r.name,
    fullName: r.full_name,
    isPrivate: Boolean(r.private),
    description: r.description,
    language: r.language,
    stars: r.stargazers_count ?? 0,
    fork: Boolean(r.fork),
    defaultBranch: r.default_branch || "main",
    pushedAt: r.pushed_at,
  };
}

/** Repos for the connected token account (includes private repos). */
export async function listReposForToken(token: string): Promise<GhRepo[]> {
  const data = await ghJson<ApiRepo[]>("/user/repos?per_page=100&sort=pushed&affiliation=owner", token);
  return (data ?? []).map(mapRepo);
}

/** Public repos of a user or organisation. A token avoids the shared
    anonymous rate limit (60/hour per IP) without changing the result. */
export async function listPublicRepos(owner: string, token?: string | null): Promise<GhRepo[]> {
  const data = await ghJson<ApiRepo[]>(
    `/users/${encodeURIComponent(owner)}/repos?per_page=100&sort=pushed&type=owner`,
    token ?? null
  );
  return (data ?? []).map(mapRepo);
}

export async function listBranches(owner: string, repo: string, token: string | null): Promise<string[]> {
  const data = await ghJson<Array<{ name: string }>>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`,
    token
  );
  return (data ?? []).map((b) => b.name);
}

export async function getRepoMeta(
  owner: string,
  repo: string,
  token: string | null
): Promise<{ defaultBranch: string; isPrivate: boolean; exists: boolean; owner: string; repo: string }> {
  try {
    const data = await ghJson<ApiRepo>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      token
    );
    const [canonicalOwner, canonicalRepo] = data.full_name.split("/");
    return {
      defaultBranch: data.default_branch || "main",
      isPrivate: Boolean(data.private),
      exists: true,
      owner: canonicalOwner || owner,
      repo: canonicalRepo || repo,
    };
  } catch (error) {
    if (error instanceof GhError && error.status === 404) {
      return { defaultBranch: "main", isPrivate: false, exists: false, owner, repo };
    }
    throw error;
  }
}

export async function getLatestCommit(owner: string, repo: string, ref: string, token: string | null): Promise<GhCommit> {
  const data = await ghJson<{
    sha: string;
    commit?: { message?: string };
  }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`, token);
  return {
    sha: data.sha ?? "",
    message: (data.commit?.message ?? "").split("\n")[0].slice(0, 120),
  };
}

/** File tree for a ref — used for private-repo deploys (raw blob fetches, no tarball). */
export async function getRepoTree(
  owner: string,
  repo: string,
  ref: string,
  token: string | null
): Promise<{ truncated: boolean; files: Array<{ path: string; size: number }> }> {
  const data = await ghJson<{
    truncated?: boolean;
    tree?: Array<{ path: string; type: string; size?: number }>;
  }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`, token, 20000);
  const files = (data.tree ?? [])
    .filter((n) => n.type === "blob" && typeof n.size === "number")
    .map((n) => ({ path: n.path, size: n.size as number }));
  return { truncated: Boolean(data.truncated), files };
}

/* ---------- contents + Actions API (remote build) ---------- */

export async function getFileContents(
  owner: string,
  repo: string,
  path: string,
  ref: string,
  token: string | null
): Promise<{ sha: string; content: string } | null> {
  const res = await ghFetch(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}?ref=${encodeURIComponent(ref)}`,
    token
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new GhError(`GitHub API returned ${res.status} while reading ${path}`, res.status);
  const data = (await res.json()) as { sha?: string; content?: string; encoding?: string };
  if (!data.sha || data.encoding !== "base64" || typeof data.content !== "string") return null;
  return { sha: data.sha, content: data.content.replace(/\n/g, "") };
}

/** Create or update a file via the contents API. Returns the new file sha. */
export async function putFileContents(
  owner: string,
  repo: string,
  path: string,
  branch: string,
  contentBase64: string,
  message: string,
  existingSha: string | null,
  token: string
): Promise<string> {
  const res = await ghFetch(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`,
    token,
    15000
  );
  if (res.status === 403) {
    throw new GhError(
      "GitHub refused the write — your token needs the workflow scope (classic token with repo + workflow) to install build files. Regenerate the token, reconnect, and redeploy.",
      403
    );
  }
  if (!res.ok && res.status !== 404) {
    throw new GhError(`GitHub API returned ${res.status} while writing ${path}`, res.status);
  }
  const body: Record<string, unknown> = { message, content: contentBase64, branch };
  if (existingSha) body.sha = existingSha;
  const put = await fetch(`${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`, {
    method: "PUT",
    headers: { ...headers(token), "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (put.status === 403) {
    throw new GhError(
      "GitHub refused the write — your token needs the workflow scope (classic token with repo + workflow) to install build files. Regenerate the token, reconnect, and redeploy.",
      403
    );
  }
  if (!put.ok) {
    throw new GhError(`GitHub API returned ${put.status} while writing ${path}`, put.status);
  }
  const data = (await put.json()) as { content?: { sha?: string } };
  if (!data.content?.sha) throw new GhError("GitHub did not confirm the file write", 502);
  return data.content.sha;
}

export async function dispatchWorkflow(
  owner: string,
  repo: string,
  workflowFile: string,
  ref: string,
  inputs: Record<string, string>,
  token: string
): Promise<void> {
  // workflow_dispatch is POST-only (204 on success). A workflow file that was
  // just installed can 404 until Actions indexes it — retry through that window.
  const url = `${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${workflowFile}/dispatches`;
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(attempt * 2000); // 2s, 4s backoff
    let res: Response | null = null;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { ...headers(token), "content-type": "application/json" },
        body: JSON.stringify({ ref, inputs }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new GhError("Could not reach github.com while dispatching the build — try again", 503);
    }
    lastStatus = res.status;
    if (res.status === 204) return;
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
      throw new GhError(
        "GitHub API rate limit reached while dispatching — wait about an hour or reconnect a token (5,000 requests/hour).",
        429
      );
    }
    if (res.status === 403) {
      throw new GhError(
        "GitHub refused to dispatch the build — your token needs the workflow scope (classic token with repo + workflow), and Actions must be enabled on this repository.",
        403
      );
    }
    if (res.status !== 404) break; // only the indexing race is worth retrying
  }
  if (lastStatus === 404) {
    throw new GhError(
      "GitHub could not find the build workflow to dispatch (404) — Actions may still be indexing the newly installed file. Redeploy in a minute, and check Actions is enabled on this repository.",
      404
    );
  }
  throw new GhError(`GitHub API returned ${lastStatus} while dispatching the build`, lastStatus);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GhRun {
  id: number;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  runNumber: number;
  createdAt: string;
  event: string;
  path: string;
}

export async function listWorkflowRunsForSha(
  owner: string,
  repo: string,
  sha: string,
  token: string | null
): Promise<GhRun[]> {
  const data = await ghJson<{
    workflow_runs?: Array<{
      id: number;
      status: string;
      conclusion: string | null;
      html_url: string;
      run_number: number;
      created_at: string;
      event: string;
      path: string;
    }>;
  }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=10`,
    token
  );
  return (data.workflow_runs ?? []).map((r) => ({
    id: r.id,
    status: r.status,
    conclusion: r.conclusion,
    htmlUrl: r.html_url,
    runNumber: r.run_number,
    createdAt: r.created_at,
    event: r.event,
    path: r.path,
  }));
}

export async function getRunJobs(
  owner: string,
  repo: string,
  runId: number,
  token: string | null
): Promise<Array<{ name: string; status: string; conclusion: string | null; steps: Array<{ name: string; conclusion: string | null }> }>> {
  const data = await ghJson<{
    jobs?: Array<{
      name: string;
      status: string;
      conclusion: string | null;
      steps?: Array<{ name: string; conclusion: string | null }>;
    }>;
  }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/jobs?per_page=20`, token);
  return (data.jobs ?? []).map((j) => ({
    name: j.name,
    status: j.status,
    conclusion: j.conclusion,
    steps: j.steps ?? [],
  }));
}

export async function listRunArtifacts(
  owner: string,
  repo: string,
  runId: number,
  token: string | null
): Promise<Array<{ id: number; name: string; sizeInBytes: number; expired: boolean }>> {
  const data = await ghJson<{
    artifacts?: Array<{ id: number; name: string; size_in_bytes: number; expired: boolean }>;
  }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/artifacts?per_page=20`, token);
  return (data.artifacts ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    sizeInBytes: a.size_in_bytes,
    expired: a.expired,
  }));
}

/** Download an artifact zip. Follows the 302 to the signed URL. */
export async function getArtifactZip(owner: string, repo: string, artifactId: number, token: string): Promise<Uint8Array> {
  const res = await ghFetch(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/artifacts/${artifactId}/zip`,
    token,
    60000
  );
  if (!res.ok) throw new GhError(`GitHub API returned ${res.status} while downloading the build artifact`, res.status);
  return new Uint8Array(await res.arrayBuffer());
}

export async function deleteArtifact(owner: string, repo: string, artifactId: number, token: string): Promise<void> {
  await fetch(`${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/artifacts/${artifactId}`, {
    method: "DELETE",
    headers: headers(token),
    signal: AbortSignal.timeout(10000),
  }).catch(() => undefined);
}

export async function cancelWorkflowRun(owner: string, repo: string, runId: number, token: string): Promise<void> {
  await fetch(`${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/cancel`, {
    method: "POST",
    headers: headers(token),
    signal: AbortSignal.timeout(10000),
  }).catch(() => undefined);
}
