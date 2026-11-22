export interface RemoteBuildIdentity {
  owner: string;
  repo: string;
  branch: string;
  commitSha: string;
}

export interface GitHubActionsOidcClaims {
  repository?: unknown;
  ref?: unknown;
  sha?: unknown;
  workflow_sha?: unknown;
  ref_type?: unknown;
  workflow_ref?: unknown;
  workflow?: unknown;
  event_name?: unknown;
  run_id?: unknown;
}

/**
 * Bind the one-time secret exchange to the exact repository, branch, commit,
 * workflow file and workflow_dispatch event that NexoraEdge dispatched.
 */
export function matchesRemoteBuildIdentity(
  claims: GitHubActionsOidcClaims,
  expected: RemoteBuildIdentity
): boolean {
  const expectedRef = `refs/heads/${expected.branch}`;
  const expectedWorkflowRef =
    `${expected.owner}/${expected.repo}/.github/workflows/nexora-build.yml@${expectedRef}`;

  return (
    typeof claims.repository === "string" &&
    claims.repository.toLowerCase() === `${expected.owner}/${expected.repo}`.toLowerCase() &&
    claims.ref === expectedRef &&
    claims.sha === expected.commitSha &&
    claims.workflow_sha === expected.commitSha &&
    claims.ref_type === "branch" &&
    claims.workflow_ref === expectedWorkflowRef &&
    claims.workflow === "NexoraEdge Build" &&
    claims.event_name === "workflow_dispatch" &&
    typeof claims.run_id === "string" &&
    /^\d+$/.test(claims.run_id)
  );
}
