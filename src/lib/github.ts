/* GitHub API client for the deploy pipeline (Workers-safe: plain fetch only).
   Token precedence: per-user PAT stored in D1 → optional server-side
   GITHUB_TOKEN runtime variable → anonymous (60 req/hour per IP).

   Never returns or logs token values. */

import type { PrismaClient } from "@prisma/client";
import { getRuntimeEnv } from "@/lib/runtime-env";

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

export async function getUserToken(db: PrismaClient, userId: string): Promise<string | null> {
  const row = await db.githubToken.findUnique({ where: { userId } }).catch(() => null);
  return row?.token ?? null;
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
): Promise<{ defaultBranch: string; isPrivate: boolean; exists: boolean }> {
  try {
    const data = await ghJson<ApiRepo>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      token
    );
    return { defaultBranch: data.default_branch || "main", isPrivate: Boolean(data.private), exists: true };
  } catch (error) {
    if (error instanceof GhError && error.status === 404) {
      return { defaultBranch: "main", isPrivate: false, exists: false };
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
