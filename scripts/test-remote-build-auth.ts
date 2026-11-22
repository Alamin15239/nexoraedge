import { matchesRemoteBuildIdentity } from "../src/lib/remote-build-auth.ts";

const expected = {
  owner: "Alamin15239",
  repo: "customer-site",
  branch: "feature/release",
  commitSha: "a".repeat(40),
};
const valid = {
  repository: "Alamin15239/customer-site",
  ref: "refs/heads/feature/release",
  sha: expected.commitSha,
  workflow_sha: expected.commitSha,
  ref_type: "branch",
  workflow_ref: "Alamin15239/customer-site/.github/workflows/nexora-build.yml@refs/heads/feature/release",
  workflow: "NexoraEdge Build",
  event_name: "workflow_dispatch",
  run_id: "123456789",
};

if (!matchesRemoteBuildIdentity(valid, expected)) {
  throw new Error("valid GitHub OIDC deployment identity was rejected");
}
for (const [field, value] of Object.entries({
  repository: "attacker/other-repo",
  ref: "refs/heads/main",
  sha: "b".repeat(40),
  workflow_sha: "c".repeat(40),
  ref_type: "tag",
  workflow_ref: "Alamin15239/customer-site/.github/workflows/other.yml@refs/heads/feature/release",
  workflow: "Untrusted workflow",
  event_name: "pull_request",
  run_id: "not-a-run-id",
})) {
  if (matchesRemoteBuildIdentity({ ...valid, [field]: value }, expected)) {
    throw new Error(`mismatched OIDC claim ${field} was accepted`);
  }
}
console.log("REMOTE BUILD OIDC IDENTITY TESTS PASSED");
