import { advanceRemoteBuild } from "../src/lib/remote-build";

const originalFetch = globalThis.fetch;
const now = Date.now();
const markerDate = new Date(now - 5_000);
const runDate = new Date(now - 4_000);
const owner = "Alamin15239";
const repoName = "customer-site";
const commitSha = "a".repeat(40);
const runId = 123456789;
const apiPrefix = "https://api.github.com/repos/Alamin15239/customer-site";

let runState: { status: string; conclusion: string | null } = { status: "in_progress", conclusion: null };
let jobsRequested = false;
let artifactsRequested = false;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/actions/runs?head_sha=")) {
    return Response.json({
      workflow_runs: [{
        id: runId,
        status: runState.status,
        conclusion: runState.conclusion,
        html_url: "https://github.com/Alamin15239/customer-site/actions/runs/123456789",
        run_number: 17,
        created_at: runDate.toISOString(),
        event: "workflow_dispatch",
        path: ".github/workflows/nexora-build.yml@refs/heads/main",
      }],
    });
  }
  if (url.includes("/actions/runs/123456789/jobs")) {
    jobsRequested = true;
    return Response.json({ jobs: [{ name: "build", status: "completed", conclusion: "failure", steps: [{ name: "Build", conclusion: "failure" }] }] });
  }
  if (url.includes("/artifacts?")) {
    artifactsRequested = true;
    return Response.json({ artifacts: [] });
  }
  return new Response(JSON.stringify({ message: "unexpected request" }), { status: 404 });
}) as typeof fetch;

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}
function deployment(status = "BUILDING") {
  return {
    id: "dep_lifecycle",
    siteId: "site_lifecycle",
    owner,
    repo: repoName,
    branch: "main",
    commitSha,
    status,
  };
}
function fakeDb(options: {
  deploymentStatus?: string;
  claimPublish?: boolean;
  fileCount?: number;
} = {}) {
  const writes: Array<{ where?: Record<string, any>; data?: Record<string, any> }> = [];
  const logs: Array<Record<string, any>> = [];
  let siteStatus = "";
  let boundRunId: bigint | null = null;
  const db = {
    deployment: {
      findUnique: async () => deployment(options.deploymentStatus),
      updateMany: async (args: { where?: Record<string, any>; data?: Record<string, any> }) => {
        writes.push(args);
        if (args.where?.status === "BUILDING" && args.data?.status === "DEPLOYING") {
          return { count: options.claimPublish === false ? 0 : 1 };
        }
        if (args.data?.status === "FAILED") return { count: 1 };
        return { count: 1 };
      },
    },
    deploymentLog: {
      findFirst: async () => ({ createdAt: markerDate }),
      findMany: async (args: { where?: { message?: { startsWith?: string } | string } }) => {
        const startsWith = typeof args.where?.message === "object" ? args.where.message.startsWith : undefined;
        if (startsWith === "[remote] dispatched") {
          return [{ message: "[remote] dispatched at test", createdAt: markerDate }];
        }
        return [];
      },
      create: async (args: { data: Record<string, any> }) => { logs.push(args.data); return {}; },
    },
    remoteBuildSecret: {
      updateMany: async (args: { data?: { runId?: bigint | null } }) => {
        if (args.data && "runId" in args.data) boundRunId = args.data.runId ?? null;
        return { count: 1 };
      },
      deleteMany: async () => ({ count: 0 }),
    },
    site: {
      findUnique: async () => ({ status: "ACTIVE", fileCount: options.fileCount ?? 4 }),
      update: async (args: { data: { status: string } }) => { siteStatus = args.data.status; return {}; },
    },
  } as any;
  return { db, writes, logs, get siteStatus() { return siteStatus; }, get boundRunId() { return boundRunId; } };
}

async function main() {
  try {
    // A running GitHub Actions job is bound to the deployment and stays BUILDING.
    runState = { status: "in_progress", conclusion: null };
    const running = fakeDb();
    await advanceRemoteBuild(running.db, "dep_lifecycle", "ghp_test");
    assert(running.boundRunId === BigInt(runId), "in-progress workflow run was not bound to the deployment");
    assert(!running.writes.some((w) => w.data?.status === "SUCCESS" || w.data?.status === "FAILED"), "in-progress build was marked terminal");
    assert(running.logs.some((l) => String(l.message).includes("in_progress")), "workflow status transition was not logged");

    // A failed remote build marks only the deployment failed and keeps the prior site active.
    runState = { status: "completed", conclusion: "failure" };
    jobsRequested = false;
    const failed = fakeDb();
    await advanceRemoteBuild(failed.db, "dep_lifecycle", "ghp_test");
    assert(jobsRequested, "failed workflow jobs were not inspected for a useful error");
    assert(failed.writes.some((w) => w.data?.status === "FAILED"), "failed workflow did not fail its deployment");
    assert(failed.siteStatus === "ACTIVE", "failed replacement build did not preserve the previous active site");
    assert(failed.logs.some((l) => String(l.message).includes("failed step: Build")), "failed step detail was not logged");

    // Cancellation wins the race against a successful workflow: no artifact fetch or publish claim.
    runState = { status: "completed", conclusion: "success" };
    artifactsRequested = false;
    const canceled = fakeDb({ claimPublish: false });
    await advanceRemoteBuild(canceled.db, "dep_lifecycle", "ghp_test");
    assert(!artifactsRequested, "artifact download continued after cancellation won the publish claim");
    assert(!canceled.writes.some((w) => w.data?.status === "SUCCESS"), "canceled deployment was marked successful");

    console.log("REMOTE BUILD LIFECYCLE TESTS PASSED");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await main();
