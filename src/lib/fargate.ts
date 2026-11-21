/* Container runtime (phase 2): runs customer images on AWS ECS Fargate with
   scale-to-zero.

   Lifecycle:
   - OIDC callback records the image (IMAGE_READY) → provisionSiteRuntime():
     GHCR auth in SSM, task definition, target group, ALB listener rule →
     deployment LIVE, site runtime CONTAINER + runtimeState STOPPED.
   - First visit (container-serving seam) → bootSiteTask(): RunTask (public IP
     for the GHCR pull) → STARTING; advanceBoot() describes the task, resolves
     the ENI private IP, registers it into the target group → RUNNING.
   - Stop button (or future idle reaper) → stopSiteTask(): deregister + StopTask
     → STOPPED ≈ $0. Next visit boots again.

   Routing: one internet-facing ALB; per-site listener rule matches the
   `x-nexora-site: <siteId>` header → the site's target group. The ALB is
   effectively a public multi-tenant gateway (the header only selects which
   app answers — each app is public anyway). */

import type { PrismaClient } from "@prisma/client";
import { AwsError, awsRegion, ecsCall, elbv2Call, ec2Call, ssmCall, xmlPick } from "@/lib/aws";
import { getRuntimeEnv } from "@/lib/runtime-env";
import { appSlug, getAppInstallationTokenForUser } from "@/lib/github-app";
import { deployLog, type RemoteCtx } from "@/lib/remote-build-context";

export const SITE_HEADER = "x-nexora-site";
const TASK_CPU = "256";
const TASK_MEMORY = "512";
const CONTAINER_PORT = 3000;

export interface FargateConfig {
  cluster: string;
  gateway: string;
  listenerArn: string;
  securityGroup: string;
  subnets: string[];
  vpcId: string;
  executionRoleArn: string;
  taskRoleArn: string;
}

/** All required Worker variables for the container runtime. */
export function fargateConfig(): FargateConfig {
  const get = (name: string) => getRuntimeEnv(name)?.trim() || "";
  const subnetsRaw = get("NEXORA_TASK_SUBNETS");
  return {
    cluster: get("NEXORA_ECS_CLUSTER"),
    gateway: get("NEXORA_AWS_GATEWAY").replace(/\/$/, ""),
    listenerArn: get("NEXORA_ALB_LISTENER_ARN"),
    securityGroup: get("NEXORA_TASK_SECURITY_GROUP"),
    subnets: subnetsRaw ? subnetsRaw.split(",").map((s) => s.trim()).filter(Boolean) : [],
    vpcId: get("NEXORA_TASK_VPC_ID"),
    executionRoleArn: get("NEXORA_EXECUTION_ROLE_ARN"),
    taskRoleArn: get("NEXORA_TASK_ROLE_ARN"),
  };
}

export function missingFargateVars(): string[] {
  const c = fargateConfig();
  const missing: string[] = [];
  if (!c.cluster) missing.push("NEXORA_ECS_CLUSTER");
  if (!c.gateway) missing.push("NEXORA_AWS_GATEWAY");
  if (!c.listenerArn) missing.push("NEXORA_ALB_LISTENER_ARN");
  if (!c.securityGroup) missing.push("NEXORA_TASK_SECURITY_GROUP");
  if (c.subnets.length === 0) missing.push("NEXORA_TASK_SUBNETS");
  if (!c.vpcId) missing.push("NEXORA_TASK_VPC_ID");
  if (!c.executionRoleArn) missing.push("NEXORA_EXECUTION_ROLE_ARN");
  if (!c.taskRoleArn) missing.push("NEXORA_TASK_ROLE_ARN");
  return missing;
}

function assertConfigured(): FargateConfig {
  const missing = missingFargateVars();
  if (missing.length > 0) {
    throw new AwsError(
      `Container runtime is not bootstrapped — missing Worker variables: ${missing.join(", ")} (bootstrap steps 3–6).`
    );
  }
  return fargateConfig();
}

/** AWS account id, parsed from the execution role ARN (avoids an API call). */
function accountId(config: FargateConfig): string {
  const m = config.executionRoleArn.match(/^arn:aws:iam::(\d{12}):/);
  if (!m) throw new AwsError("NEXORA_EXECUTION_ROLE_ARN is malformed — expected arn:aws:iam::<account>:role/…");
  return m[1];
}

/* ---------- image + GHCR auth ---------- */

async function currentImage(
  db: PrismaClient,
  siteId: string
): Promise<{ imageRef: string; imageDigest: string }> {
  const deployment = await db.deployment.findFirst({
    where: { siteId, imageDigest: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { id: true, imageRef: true, imageDigest: true },
  });
  if (!deployment?.imageRef || !deployment.imageDigest) {
    throw new AwsError("No built container image found for this site — redeploy first.");
  }
  return { imageRef: deployment.imageRef, imageDigest: deployment.imageDigest };
}

/**
 * GHCR docker auth for ECS repositoryCredentials: a String SSM parameter
 * /nexora/<siteId> holding {"username":…,"password":…}. Plaintext (not
 * SecureString) for v1 — reads require ssm:GetParameter on /nexora/* which
 * only the scoped control-plane user has. Prefers the GitHub App installation
 * token (Packages: Read); falls back to the customer PAT (read:packages).
 */
async function putGhcrAuthParameter(db: PrismaClient, siteId: string, userId: string, config: FargateConfig): Promise<string> {
  let authJson: string;
  try {
    const appToken = await getAppInstallationTokenForUser(db, userId);
    if (appToken) {
      let slug = "nexoraedge";
      try {
        slug = appSlug();
      } catch {
        // slug unknown — GHCR accepts any non-empty username with a valid token
      }
      authJson = JSON.stringify({ username: slug, password: appToken });
    } else {
      authJson = await patAuthJson(db, userId);
    }
  } catch {
    authJson = await patAuthJson(db, userId);
  }
  const name = `/nexora/${siteId}`;
  await ssmCall("PutParameter", {
    Name: name,
    Type: "String",
    Value: authJson,
    Overwrite: true,
  });
  return `arn:aws:ssm:${awsRegion()}:${accountId(config)}:parameter${name}`;
}

async function patAuthJson(db: PrismaClient, userId: string): Promise<string> {
  const tokenRow = await db.githubToken.findUnique({ where: { userId }, select: { token: true, ghUser: true } });
  if (!tokenRow?.token) {
    throw new AwsError(
      "No GitHub credentials on this account — install the NexoraEdge GitHub App, or connect a classic PAT with repo, workflow and read:packages scopes to pull the image from GHCR."
    );
  }
  return JSON.stringify({ username: tokenRow.ghUser || "_json_token", password: tokenRow.token });
}

/* ---------- task definition ---------- */

interface ContainerEnv {
  name: string;
  value: string;
}

async function registerTaskDefinition(
  siteId: string,
  image: string,
  credentialsParameterArn: string,
  env: ContainerEnv[]
): Promise<string> {
  const config = assertConfigured();
  const res = await ecsCall<{ taskDefinition?: { taskDefinitionArn?: string } }>("RegisterTaskDefinition", {
    family: `nexora-site-${siteId}`,
    requiresCompatibilities: ["FARGATE"],
    networkMode: "awsvpc",
    cpu: TASK_CPU,
    memory: TASK_MEMORY,
    executionRoleArn: config.executionRoleArn,
    taskRoleArn: config.taskRoleArn,
    containerDefinitions: [
      {
        name: `site-${siteId}`.slice(0, 64),
        image,
        essential: true,
        portMappings: [{ containerPort: CONTAINER_PORT, protocol: "tcp" }],
        environment: env,
        repositoryCredentials: { credentialsParameter: credentialsParameterArn },
        linuxParameters: { initProcessEnabled: true },
        logConfiguration: {
          logDriver: "awslogs",
          options: {
            "awslogs-group": "/nexora",
            "awslogs-region": awsRegion(),
            "awslogs-stream-prefix": siteId,
            "awslogs-create-group": "true",
          },
        },
      },
    ],
  });
  const arn = res.taskDefinition?.taskDefinitionArn;
  if (!arn) throw new AwsError("ECS did not return a task definition ARN");
  return arn;
}

/* ---------- target group + ALB rule ---------- */

export function targetGroupName(siteId: string): string {
  return `nexora-${siteId}`.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32);
}

async function ensureTargetGroup(db: PrismaClient, siteId: string): Promise<string> {
  const site = await db.site.findUnique({ where: { id: siteId }, select: { awsTargetGroupArn: true } });
  if (site?.awsTargetGroupArn) return site.awsTargetGroupArn;

  const config = assertConfigured();
  const xml = await elbv2Call("CreateTargetGroup", {
    Name: targetGroupName(siteId),
    Protocol: "HTTP",
    Port: String(CONTAINER_PORT),
    VpcId: config.vpcId,
    HealthCheckProtocol: "HTTP",
    HealthCheckPath: "/",
    HealthCheckIntervalSeconds: "15",
    HealthyThresholdCount: "2",
    UnhealthyThresholdCount: "3",
    "Matcher.HttpCode": "200-399",
  });
  const arn = xmlPick(xml, "TargetGroupArn");
  if (!arn) throw new AwsError("ELBv2 did not return a TargetGroupArn");
  return arn;
}

async function ensureListenerRule(db: PrismaClient, siteId: string, targetGroupArn: string): Promise<string> {
  const site = await db.site.findUnique({ where: { id: siteId }, select: { awsRuleArn: true } });
  if (site?.awsRuleArn) return site.awsRuleArn;

  const config = assertConfigured();
  const rulesXml = await elbv2Call("DescribeRules", { ListenerArn: config.listenerArn });
  let maxPriority = 0;
  for (const m of rulesXml.matchAll(/<Priority>(\d+)<\/Priority>/g)) maxPriority = Math.max(maxPriority, Number(m[1]));

  const xml = await elbv2Call("CreateRule", {
    ListenerArn: config.listenerArn,
    Priority: String(maxPriority + 1),
    "Conditions.member.1.Field": "http-header",
    "Conditions.member.1.HttpHeaderConfig.HttpHeaderName": SITE_HEADER,
    "Conditions.member.1.HttpHeaderConfig.Values.member.1": siteId,
    "Actions.member.1.Type": "forward",
    "Actions.member.1.TargetGroupArn": targetGroupArn,
  });
  const ruleArn = xmlPick(xml, "RuleArn");
  if (!ruleArn) throw new AwsError("ELBv2 did not return a RuleArn");
  return ruleArn;
}

/* ---------- provisioning (after IMAGE_READY) ---------- */

export async function provisionSiteRuntime(db: PrismaClient, deploymentId: string, siteId: string, userId: string): Promise<void> {
  const ctx: RemoteCtx = { db, deploymentId };
  try {
    assertConfigured();
    const image = await currentImage(db, siteId);

    await deployLog(ctx, "step", "Provisioning the container runtime on AWS Fargate…");

    // Env vars for the running container (runtime DATABASE_URL etc.).
    const envRows = await db.siteEnvVar.findMany({ where: { siteId }, select: { key: true, value: true } });
    const env: ContainerEnv[] = envRows.map((r) => ({ name: r.key, value: r.value }));

    // 1. GHCR pull credentials in SSM.
    const config = assertConfigured();
    const credentialsParameterArn = await putGhcrAuthParameter(db, siteId, userId, config);
    await deployLog(ctx, "info", "GHCR pull credentials stored in SSM");

    // 2. Task definition (pinned image digest; family = latest revision).
    const taskDefinitionArn = await registerTaskDefinition(siteId, `${image.imageRef}@${image.imageDigest}`, credentialsParameterArn, env);
    await deployLog(ctx, "info", `Task definition registered (${taskDefinitionArn.split("/").pop()})`);

    // 3. Target group + ALB rule (created once, reused across redeploys).
    const targetGroupArn = await ensureTargetGroup(db, siteId);
    const ruleArn = await ensureListenerRule(db, siteId, targetGroupArn);
    await deployLog(ctx, "info", "ALB routing registered (header rule → target group)");

    // 4. Park the app (scale-to-zero): the first visit boots the task.
    await db.site.update({
      where: { id: siteId },
      data: {
        runtime: "CONTAINER",
        runtimeState: "STOPPED",
        status: "LIVE",
        lastError: null,
        awsTargetGroupArn: targetGroupArn,
        awsRuleArn: ruleArn,
        awsTaskArn: null,
      },
    });
    await db.deployment.update({
      where: { id: deploymentId },
      data: { status: "LIVE", finishedAt: new Date(), warnings: "Provisioned on AWS Fargate — first visit boots the container" },
    });
    await deployLog(ctx, "step", "Deployment LIVE — visiting the site boots the container on Fargate");
    await deployLog(ctx, "info", "Stopped tasks cost $0; visits auto-start the app (wake page ~30–60s on a cold boot).");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Provisioning failed";
    await deployLog(ctx, "error", `Provisioning failed: ${message}`);
    await db.site.update({ where: { id: siteId }, data: { lastError: message.slice(0, 400) } }).catch(() => undefined);
    // The image stays IMAGE_READY — a redeploy or the Start action retries.
  }
}

/* ---------- boot / stop ---------- */

export interface BootResult {
  state: "STOPPED" | "STARTING" | "RUNNING";
  detail?: string;
}

/** Start the task if stopped, and advance STARTING → RUNNING (registering the IP). */
export async function bootSiteTask(db: PrismaClient, siteId: string): Promise<BootResult> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { runtimeState: true, awsTaskArn: true, awsTargetGroupArn: true },
  });
  if (!site) throw new AwsError("Site not found");
  const config = assertConfigured();

  if (site.runtimeState === "RUNNING") return { state: "RUNNING" };

  if (site.runtimeState === "STARTING" && site.awsTaskArn) {
    return advanceBoot(db, siteId, site.awsTaskArn, site.awsTargetGroupArn ?? "");
  }

  // STOPPED (or stuck STARTING without a task) → run the latest task definition.
  const res = await ecsCall<{ tasks?: Array<{ taskArn?: string }> }>("RunTask", {
    cluster: config.cluster,
    taskDefinition: `nexora-site-${siteId}`,
    count: 1,
    launchType: "FARGATE",
    networkConfiguration: {
      awsvpcConfiguration: { subnets: config.subnets, securityGroups: [config.securityGroup], assignPublicIp: "ENABLED" },
    },
  });
  const taskArn = res.tasks?.[0]?.taskArn;
  if (!taskArn) throw new AwsError("ECS did not start a task — check cluster capacity and IAM roles.");
  await db.site.update({ where: { id: siteId }, data: { runtimeState: "STARTING", awsTaskArn: taskArn, lastError: null } });
  return { state: "STARTING", detail: "task started" };
}

/** Describe the booting task; when RUNNING, resolve the ENI IP and register it. */
async function advanceBoot(db: PrismaClient, siteId: string, taskArn: string, targetGroupArn: string): Promise<BootResult> {
  const config = assertConfigured();
  const res = await ecsCall<{
    tasks?: Array<{
      lastStatus?: string;
      stopReason?: string;
      attachments?: Array<{ details?: Array<{ name?: string; value?: string }> }>;
    }>;
    failures?: Array<{ reason?: string }>;
  }>("DescribeTasks", { cluster: config.cluster, tasks: [taskArn] });
  const task = res.tasks?.[0];
  if (!task) throw new AwsError("ECS lost the booting task — try starting again.");

  if (task.lastStatus === "RUNNING") {
    const eniId = task.attachments?.[0]?.details?.find((d) => d.name === "networkInterfaceId")?.value;
    if (!eniId) return { state: "STARTING", detail: "waiting for network interface" };

    const eniXml = await ec2Call("DescribeNetworkInterfaces", { "NetworkInterfaceIds.member.1": eniId });
    const privateIp = xmlPick(eniXml, "privateIpAddress");
    if (!privateIp) return { state: "STARTING", detail: "waiting for network address" };

    if (targetGroupArn) {
      // Deregister stale targets, register the fresh IP.
      const healthXml = await elbv2Call("DescribeTargetHealth", { TargetGroupArn: targetGroupArn });
      const staleIds = [...healthXml.matchAll(/<Target><Id>([^<]+)<\/Id>/g)].map((m) => m[1]);
      for (const id of staleIds) {
        await elbv2Call("DeregisterTargets", { TargetGroupArn: targetGroupArn, "Targets.member.1.Id": id });
      }
      await elbv2Call("RegisterTargets", {
        TargetGroupArn: targetGroupArn,
        "Targets.member.1.Id": privateIp,
        "Targets.member.1.Port": String(CONTAINER_PORT),
      });
    }
    await db.site.update({ where: { id: siteId }, data: { runtimeState: "RUNNING" } });
    return { state: "RUNNING" };
  }

  if (task.lastStatus === "STOPPED") {
    const reason = task.stopReason ?? res.failures?.[0]?.reason ?? "task stopped";
    await db.site.update({
      where: { id: siteId },
      data: { runtimeState: "STOPPED", awsTaskArn: null, lastError: `Container failed to boot: ${reason}`.slice(0, 400) },
    });
    return { state: "STOPPED", detail: reason };
  }

  // PROVISIONING / PENDING — still booting.
  return { state: "STARTING", detail: task.lastStatus };
}

/** Manual stop (Start/Stop buttons): deregister targets + stop the task. */
export async function stopSiteTask(db: PrismaClient, siteId: string): Promise<void> {
  const site = await db.site.findUnique({ where: { id: siteId }, select: { awsTaskArn: true, awsTargetGroupArn: true } });
  if (!site) throw new AwsError("Site not found");
  const config = assertConfigured();

  if (site.awsTargetGroupArn) {
    const healthXml = await elbv2Call("DescribeTargetHealth", { TargetGroupArn: site.awsTargetGroupArn });
    const ids = [...healthXml.matchAll(/<Target><Id>([^<]+)<\/Id>/g)].map((m) => m[1]);
    for (const id of ids) {
      await elbv2Call("DeregisterTargets", { TargetGroupArn: site.awsTargetGroupArn, "Targets.member.1.Id": id });
    }
  }
  if (site.awsTaskArn) {
    await ecsCall("StopTask", { cluster: config.cluster, taskArn: site.awsTaskArn, reason: "stopped by NexoraEdge (scale-to-zero)" });
  }
  await db.site.update({ where: { id: siteId }, data: { runtimeState: "STOPPED", awsTaskArn: null } });
}
