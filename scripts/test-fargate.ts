/* Validation harness for the phase-2 Fargate runtime (run with bun):
   1. missingFargateVars() — config detection
   2. targetGroupName() — ELBv2 naming rules
   3. xmlPick() — AWS XML response parsing
   4. SigV4 — aws4fetch signs requests with our headers preserved
   5. provisionSiteRuntime → LIVE with stubbed AWS APIs (real local sqlite DB)
   6. boot → advance (register IP) → RUNNING → proxy passthrough → stop */
import { existsSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { AwsClient } from "aws4fetch";
import { missingFargateVars, targetGroupName, provisionSiteRuntime, bootSiteTask, stopSiteTask, SITE_HEADER } from "@/lib/fargate";
import { serveContainerSite } from "@/lib/container-serving";
import { xmlPick } from "@/lib/aws";
import { ensureSitesSchema } from "@/lib/sites-schema";
import { PrismaClient } from "@prisma/client";

let failures = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok    ${name}`))
    .catch((e) => {
      failures++;
      console.log(`  FAIL  ${name}: ${e instanceof Error ? e.message : e}`);
    });
}

/* ---------- 1. config detection (before any env is set) ---------- */
console.log("1. fargateConfig()");
await check("missingFargateVars lists every required variable", () => {
  const missing = missingFargateVars();
  const required = [
    "NEXORA_ECS_CLUSTER",
    "NEXORA_AWS_GATEWAY",
    "NEXORA_ALB_LISTENER_ARN",
    "NEXORA_TASK_SECURITY_GROUP",
    "NEXORA_TASK_SUBNETS",
    "NEXORA_TASK_VPC_ID",
    "NEXORA_EXECUTION_ROLE_ARN",
    "NEXORA_TASK_ROLE_ARN",
  ];
  for (const name of required) if (!missing.includes(name)) throw new Error(`missing ${name} not reported`);
});

/* ---------- 2. target group naming ---------- */
console.log("2. targetGroupName()");
await check("≤32 chars, lowercase, ELB-safe characters", () => {
  const longCuid = "c" + "m4x8v2qk91ofqz7wj3e5rtab".repeat(2);
  const name = targetGroupName(longCuid);
  if (name.length > 32) throw new Error(`length ${name.length}`);
  if (name !== name.toLowerCase() || /[^a-z0-9-]/.test(name)) throw new Error(name);
});

/* ---------- 3. XML picking ---------- */
console.log("3. xmlPick()");
await check("extracts fields from ELBv2 XML", () => {
  const xml = `<CreateTargetGroupResponse><CreateTargetGroupResult><TargetGroups><member><TargetGroupArn>arn:aws:elasticloadbalancing:us-east-1:111:targetgroup/nexora-x/abc</TargetGroupArn></member></TargetGroups></CreateTargetGroupResult></CreateTargetGroupResponse>`;
  const arn = xmlPick(xml, "TargetGroupArn");
  if (arn !== "arn:aws:elasticloadbalancing:us-east-1:111:targetgroup/nexora-x/abc") throw new Error(arn ?? "null");
});

/* ---------- 4. SigV4 signing ---------- */
console.log("4. SigV4 (aws4fetch)");
await check("signs requests with a well-formed Authorization header", async () => {
  const signer = new AwsClient({ accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret", region: "us-east-1", service: "ecs" });
  const signed = await signer.sign("https://ecs.us-east-1.amazonaws.com/", {
    method: "POST",
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": "AmazonEC2ContainerServiceV20141113.RunTask" },
    body: "{}",
  });
  const auth = signed.headers.get("authorization") ?? "";
  if (!auth.startsWith("AWS4-HMAC-SHA256")) throw new Error(auth);
  if (!signed.headers.get("x-amz-date")) throw new Error("missing x-amz-date");
});

/* ---------- stubbed AWS + gateway fetch for the DB-backed flow ---------- */
console.log("5. provision → boot → proxy → stop (stubbed AWS, real sqlite)");

const CALLS: Array<{ url: string; body: string; method: string; headerSite: string | null; headers: Record<string, string> }> = [];
let describeTaskStatus = "PROVISIONING";
let runTaskCount = 0;

async function stubFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let body = "";
  let headers: Record<string, string> = {};
  if (input instanceof Request) {
    body = await input.clone().text();
    headers = Object.fromEntries(input.headers.entries());
  } else {
    headers = init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : {};
    body = typeof init?.body === "string" ? init.body : "";
  }
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  CALLS.push({ url, body, method, headerSite: headers["x-nexora-site"] ?? null, headers });
  const respond = (payload: string, type = "text/plain", status = 200) =>
    new Response(payload, { status, headers: { "content-type": type } });

  if (url.includes("aws-gateway.nexoraedge.digital")) {
    return respond(`proxied:${url}`, "text/plain", 200, );
  }
  if (url.includes("ssm.")) return respond("{}");
  if (url.includes("ecs.")) {
    const target = headers["x-amz-target"] ?? "";
    if (target.endsWith("RegisterTaskDefinition")) {
      return respond(JSON.stringify({ taskDefinition: { taskDefinitionArn: "arn:aws:ecs:us-east-1:111:task-definition/nexora-site-x:1" } }), "application/json");
    }
    if (target.endsWith("RunTask")) {
      runTaskCount++;
      return respond(JSON.stringify({ tasks: [{ taskArn: `arn:aws:ecs:us-east-1:111:task/nexora-site-x/${1000 + runTaskCount}` }] }), "application/json");
    }
    if (target.endsWith("DescribeTasks")) {
      const details =
        describeTaskStatus === "RUNNING"
          ? `,${JSON.stringify({ name: "networkInterfaceId", value: "eni-0123456789" }).slice(1, -1)}`
          : "";
      const attachments = describeTaskStatus === "RUNNING" ? `"attachments":[{"details":[{"name":"networkInterfaceId","value":"eni-0123456789"}]}]` : "";
      void details;
      return respond(
        JSON.stringify({
          tasks: [
            describeTaskStatus === "RUNNING"
              ? { lastStatus: "RUNNING", attachments: [{ details: [{ name: "networkInterfaceId", value: "eni-0123456789" }] }] }
              : { lastStatus: describeTaskStatus },
          ],
        }),
        "application/json"
      );
    }
    if (target.endsWith("StopTask")) return respond(JSON.stringify({ task: {} }), "application/json");
    return respond("{}", "application/json");
  }
  if (url.includes("elasticloadbalancing.")) {
    const action = body.match(/Action=([^&]+)/)?.[1] ?? "";
    if (action === "CreateTargetGroup") {
      return respond("<CreateTargetGroupResponse><CreateTargetGroupResult><TargetGroups><member><TargetGroupArn>arn:aws:elasticloadbalancing:us-east-1:111:targetgroup/nexora-tg/abc</TargetGroupArn></member></TargetGroups></CreateTargetGroupResult></CreateTargetGroupResponse>");
    }
    if (action === "DescribeRules") {
      return respond("<DescribeRulesResponse><DescribeRulesResult><Rules><member><Priority>5</Priority></member></Rules></DescribeRulesResult></DescribeRulesResponse>");
    }
    if (action === "CreateRule") {
      return respond("<CreateRuleResponse><CreateRuleResult><Rules><member><RuleArn>arn:aws:elasticloadbalancing:us-east-1:111:listener-rule/nexora-rule/x</RuleArn></member></Rules></CreateRuleResult></CreateRuleResponse>");
    }
    if (action === "DescribeTargetHealth") {
      return respond(`<DescribeTargetHealthResponse><DescribeTargetHealthResult><TargetHealthDescriptions><member><Target><Id>10.0.0.99</Id><Port>3000</Port></Target></member></TargetHealthDescriptions></DescribeTargetHealthResult></DescribeTargetHealthResponse>`);
    }
    return respond("<RegisterTargetsResponse/>");
  }
  if (url.includes("ec2.")) {
    return respond("<DescribeNetworkInterfacesResponse><networkInterfaces><item><privateIpAddress>10.0.0.42</privateIpAddress></item></networkInterfaces></DescribeNetworkInterfacesResponse>");
  }
  return respond("unrouted", "text/plain", 500);
}

const realFetch = globalThis.fetch;
globalThis.fetch = stubFetch as typeof fetch;

// Worker env for the runtime (after the missing-vars test).
process.env.AWS_ACCESS_KEY_ID = "AKIAEXAMPLE";
process.env.AWS_SECRET_ACCESS_KEY = "secret";
process.env.AWS_REGION = "us-east-1";
process.env.NEXORA_ECS_CLUSTER = "fortunate-elephant-mvxeov";
process.env.NEXORA_AWS_GATEWAY = "https://aws-gateway.nexoraedge.digital";
process.env.NEXORA_ALB_LISTENER_ARN = "arn:aws:elasticloadbalancing:us-east-1:111:listener/nexora/listener-443";
process.env.NEXORA_TASK_SECURITY_GROUP = "sg-nexora";
process.env.NEXORA_TASK_SUBNETS = "subnet-a,subnet-b";
process.env.NEXORA_TASK_VPC_ID = "vpc-nexora";
process.env.NEXORA_EXECUTION_ROLE_ARN = "arn:aws:iam::160771424482:role/nexoraTaskExecutionRole";
process.env.NEXORA_TASK_ROLE_ARN = "arn:aws:iam::160771424482:role/nexoraTaskRole";

// Local sqlite database with the full schema.
const dbPath = "db/fargate-test.db";
for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
const req = createRequire(import.meta.url);
const { PrismaBetterSQLite3 } = req("@prisma/adapter-better-sqlite3");
const db = new PrismaClient({ adapter: new PrismaBetterSQLite3({ url: `file:${dbPath}` }) }) as unknown as PrismaClient;

await db.$executeRawUnsafe(
  `CREATE TABLE IF NOT EXISTS "User" (
     "id" TEXT NOT NULL PRIMARY KEY, "email" TEXT NOT NULL, "name" TEXT NOT NULL, "password" TEXT NOT NULL,
     "role" TEXT NOT NULL DEFAULT 'CUSTOMER', "emailVerifiedAt" DATETIME, "sessionVersion" INTEGER NOT NULL DEFAULT 0,
     "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL)`
);
await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`);
await ensureSitesSchema(db);

const user = await db.user.create({ data: { email: `fargate-test-${Date.now()}@example.com`, name: "F", password: "x" } });
await db.githubToken.create({ data: { userId: user.id, token: "ghp_testtoken", ghUser: "alamin15239" } });
const site = await db.site.create({
  data: { userId: user.id, subdomain: `fargate-test-${Date.now()}`, name: "Fleet", repoUrl: "x", branch: "main", status: "BUILDING" },
});
const deployment = await db.deployment.create({
  data: {
    userId: user.id, siteId: site.id, owner: "alamin15239", repo: "fleet", repoUrl: "x", branch: "main",
    status: "IMAGE_READY", imageRef: "ghcr.io/alamin15239/fleet-manager-system", imageDigest: "ghcr.io/alamin15239/fleet-manager-system@sha256:" + "a".repeat(64),
  },
});
await db.siteEnvVar.create({ data: { siteId: site.id, key: "DATABASE_URL", value: "postgresql://u:p@db:5432/fleet" } });

await check("provisionSiteRuntime → site LIVE/CONTAINER/STOPPED, deployment LIVE", async () => {
  await provisionSiteRuntime(db, deployment.id, site.id, user.id);
  const after = await db.site.findUniqueOrThrow({ where: { id: site.id } });
  if (after.runtime !== "CONTAINER") throw new Error(`runtime: ${after.runtime}`);
  if (after.runtimeState !== "STOPPED") throw new Error(`runtimeState: ${after.runtimeState}`);
  if (after.status !== "LIVE") throw new Error(`status: ${after.status}`);
  if (!after.awsTargetGroupArn || !after.awsRuleArn) throw new Error("TG/rule ARNs missing");
  const dep = await db.deployment.findUniqueOrThrow({ where: { id: deployment.id } });
  if (dep.status !== "LIVE") throw new Error(`deployment: ${dep.status}`);
  const ssmCallBody = CALLS.find((c) => c.url.includes("ssm."))?.body ?? "";
  if (!ssmCallBody.includes("ghp_testtoken") || !ssmCallBody.includes(`/nexora/${site.id}`)) throw new Error("GHCR auth param not stored");
});

await check("bootSiteTask → RunTask fired, site STARTING", async () => {
  const result = await bootSiteTask(db, site.id);
  if (result.state !== "STARTING") throw new Error(`state: ${result.state}`);
  if (runTaskCount !== 1) throw new Error(`RunTask count: ${runTaskCount}`);
  // RunTask is selected by the x-amz-target header, not the body.
  const runTaskCall = CALLS.filter((c) => c.url.includes("ecs.")).find((c) => c.headers["x-amz-target"]?.endsWith("RunTask"));
  if (!runTaskCall) throw new Error("RunTask call not captured");
  if (!runTaskCall.body.includes("assignPublicIp")) throw new Error("task not launched with a public IP (GHCR pull needs it)");
});

await check("advanceBoot registers the task IP and flips to RUNNING", async () => {
  describeTaskStatus = "RUNNING";
  const result = await bootSiteTask(db, site.id);
  if (result.state !== "RUNNING") throw new Error(`state: ${result.state} (${result.detail})`);
  const after = await db.site.findUniqueOrThrow({ where: { id: site.id } });
  if (after.runtimeState !== "RUNNING") throw new Error(`runtimeState: ${after.runtimeState}`);
  const registerBody = CALLS.filter((c) => c.url.includes("elasticloadbalancing.")).map((c) => c.body).find((b) => b.includes("Action=RegisterTargets")) ?? "";
  if (!registerBody.includes("10.0.0.42")) throw new Error("task IP not registered");
});

await check("serveContainerSite proxies with the site header when RUNNING", async () => {
  const req = new Request(`https://nexoraedge.digital/s/${(await db.site.findUniqueOrThrow({ where: { id: site.id } })).subdomain}/login`, { method: "GET" });
  const res = await serveContainerSite(db, req, site.id, "Fleet");
  if (res.status !== 200) throw new Error(`status: ${res.status}`);
  const body = await res.text();
  if (!body.startsWith("proxied:")) throw new Error(`body: ${body.slice(0, 50)}`);
  const gatewayCall = CALLS.filter((c) => c.url.includes("aws-gateway")).pop();
  if (!gatewayCall || gatewayCall.headerSite !== site.id) throw new Error("x-nexora-site header missing at the gateway");
  if (!gatewayCall.url.includes("/login")) throw new Error(`path not forwarded: ${gatewayCall.url}`);
});

await check("wake page when the task is stopped", async () => {
  describeTaskStatus = "PROVISIONING";
  await stopSiteTask(db, site.id);
  const after = await db.site.findUniqueOrThrow({ where: { id: site.id } });
  if (after.runtimeState !== "STOPPED") throw new Error(`runtimeState: ${after.runtimeState}`);
  const stopCall = CALLS.filter((c) => c.url.includes("ecs.")).find((c) => c.headers["x-amz-target"]?.endsWith("StopTask"));
  if (!stopCall || !stopCall.body.includes("scale-to-zero")) throw new Error("StopTask not called");
  const req = new Request("https://nexoraedge.digital/s/fleet-test/login");
  const res = await serveContainerSite(db, req, site.id, "Fleet");
  if (res.status !== 503) throw new Error(`status: ${res.status}`);
  const body = await res.text();
  if (!body.includes('http-equiv="refresh"')) throw new Error("wake page has no auto-refresh");
  if (runTaskCount < 2) throw new Error("wake-up did not trigger a boot");
});

await db.$disconnect();
for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
globalThis.fetch = realFetch;

if (failures > 0) {
  console.log(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log("\nALL FARGATE CHECKS PASSED");
