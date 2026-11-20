/* Minimal AWS API client for the Fargate container runtime (phase 2).

   Signing: aws4fetch — dependency-free SigV4 designed for Cloudflare Workers
   (Cloudflare's own docs recommend it). Credentials come from Worker secrets:
   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION (scoped IAM user —
   see phase2/iam-control-policy.json).

   Protocol notes:
   - ECS + SSM use the AWS JSON 1.1 protocol (POST JSON, JSON errors).
   - ELBv2 uses the EC2-style query protocol (form-encoded Action=..., XML
     responses) — we return raw text and pick fields with a small regex helper,
     since Workers have no DOMParser. */

import { AwsClient } from "aws4fetch";
import { getRuntimeEnv } from "@/lib/runtime-env";

export class AwsError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

let client: AwsClient | null = null;

export function awsRegion(): string {
  return getRuntimeEnv("AWS_REGION") ?? "us-east-1";
}

function awsClient(): AwsClient {
  const accessKeyId = getRuntimeEnv("AWS_ACCESS_KEY_ID");
  const secretAccessKey = getRuntimeEnv("AWS_SECRET_ACCESS_KEY");
  if (!accessKeyId || !secretAccessKey) {
    throw new AwsError(
      "AWS credentials are not configured — set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY on the Worker (bootstrap step 5)."
    );
  }
  client ??= new AwsClient({ accessKeyId, secretAccessKey, region: awsRegion() });
  return client;
}

async function signedFetch(service: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await awsClient().fetch(url, {
      ...init,
      headers: {
        "content-type": init.body && (init.body as string).startsWith("{") ? "application/x-amz-json-1.1" : "application/x-www-form-urlencoded",
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    throw new AwsError(`Could not reach AWS ${service} — ${error instanceof Error ? error.message : "network error"}`);
  }
}

async function parseAwsError(service: string, res: Response, raw: string): Promise<AwsError> {
  // JSON-protocol errors: {"__type":"...","message":"..."}
  const jsonMessage = raw.match(/"message"\s*:\s*"([^"]+)"/)?.[1];
  const jsonType = raw.match(/"__type"\s*:\s*"([^"]+)"/)?.[1];
  if (jsonMessage) return new AwsError(`AWS ${service}: ${jsonMessage}${jsonType ? ` (${jsonType.split("#").pop()})` : ""}`, res.status);
  // Query-protocol errors: <Error><Code>...</Code><Message>...</Message></Error>
  const xmlCode = raw.match(/<Code>([^<]+)<\/Code>/)?.[1];
  const xmlMessage = raw.match(/<Message>([^<]+)<\/Message>/)?.[1];
  if (xmlCode || xmlMessage) {
    return new AwsError(`AWS ${service}: ${xmlMessage ?? xmlCode ?? "unknown error"}${xmlCode ? ` (${xmlCode})` : ""}`, res.status);
  }
  return new AwsError(`AWS ${service} returned HTTP ${res.status}`, res.status);
}

/** ECS JSON-1.1 call, e.g. ecsCall("RunTask", {...}) → parsed JSON. */
export async function ecsCall<T>(action: string, body: Record<string, unknown>): Promise<T> {
  const res = await signedFetch("ecs", `https://ecs.${awsRegion()}.amazonaws.com/`, {
    method: "POST",
    headers: { "x-amz-target": `AmazonEC2ContainerServiceV20141113.${action}` },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  if (!res.ok) throw await parseAwsError("ECS", res, raw);
  return (raw ? JSON.parse(raw) : {}) as T;
}

/** SSM JSON-1.1 call, e.g. ssmCall("PutParameter", {...}). */
export async function ssmCall<T>(target: string, body: Record<string, unknown>): Promise<T> {
  const res = await signedFetch("ssm", `https://ssm.${awsRegion()}.amazonaws.com/`, {
    method: "POST",
    headers: { "x-amz-target": `AmazonSSM.${target}` },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  if (!res.ok) throw await parseAwsError("SSM", res, raw);
  return (raw ? JSON.parse(raw) : {}) as T;
}

/**
 * ELBv2 query-protocol call, e.g. elbv2Call("CreateTargetGroup", { Name: ..., ... }).
 * Returns the raw XML — use xmlPick() to extract fields.
 */
export async function elbv2Call(action: string, params: Record<string, string | string[]>): Promise<string> {
  const form = new URLSearchParams();
  form.set("Action", action);
  form.set("Version", "2015-12-01");
  let listIndex = 0;
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        form.set(`${key}.member.${++listIndex}`, item);
      }
    } else {
      form.set(key, value);
    }
  }
  const res = await signedFetch("elasticloadbalancing", `https://elasticloadbalancing.${awsRegion()}.amazonaws.com/`, {
    method: "POST",
    body: form.toString(),
  });
  const raw = await res.text();
  if (!res.ok) throw await parseAwsError("ELBv2", res, raw);
  return raw;
}

/** EC2 query-protocol call (DescribeNetworkInterfaces etc.) — XML response. */
export async function ec2Call(action: string, params: Record<string, string>): Promise<string> {
  const form = new URLSearchParams();
  form.set("Action", action);
  form.set("Version", "2016-11-15");
  for (const [key, value] of Object.entries(params)) form.set(key, value);
  const res = await signedFetch("ec2", `https://ec2.${awsRegion()}.amazonaws.com/`, {
    method: "POST",
    body: form.toString(),
  });
  const raw = await res.text();
  if (!res.ok) throw await parseAwsError("EC2", res, raw);
  return raw;
}

/** Extract the first (or n-th) occurrence of a tag's text from an AWS XML response. */
export function xmlPick(xml: string, tag: string, occurrence = 0): string | null {
  const pattern = new RegExp(`<${tag}>([^<]*)</${tag}>`, "g");
  for (let i = 0; i <= occurrence; i++) {
    const match = pattern.exec(xml);
    if (!match) return null;
    if (i === occurrence) return match[1];
  }
  return null;
}
