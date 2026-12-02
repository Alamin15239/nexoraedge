import { createHash, createHmac } from "node:crypto";

export interface NeonStorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface SiteUploadFile {
  path: string;
  data: Uint8Array;
  contentType: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Neon Object Storage is missing ${name}`);
  return value;
}

/** No credentials means retain the existing database-backed storage path. */
export function getNeonStorageConfig(): NeonStorageConfig | null {
  const names = [
    "NEON_STORAGE_ENDPOINT",
    "NEON_STORAGE_REGION",
    "NEON_STORAGE_BUCKET",
    "NEON_STORAGE_ACCESS_KEY_ID",
    "NEON_STORAGE_SECRET_ACCESS_KEY",
  ];
  if (!names.some((name) => Boolean(process.env[name]?.trim()))) return null;

  const endpoint = requiredEnv("NEON_STORAGE_ENDPOINT");
  const parsed = new URL(endpoint);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("NEON_STORAGE_ENDPOINT must be a clean HTTPS endpoint");
  }
  return {
    endpoint: parsed.origin,
    region: requiredEnv("NEON_STORAGE_REGION"),
    bucket: requiredEnv("NEON_STORAGE_BUCKET"),
    accessKeyId: requiredEnv("NEON_STORAGE_ACCESS_KEY_ID"),
    secretAccessKey: requiredEnv("NEON_STORAGE_SECRET_ACCESS_KEY"),
  };
}

function hexHash(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key: Uint8Array | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function encodePathPart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function canonicalPath(bucket: string, key: string): string {
  return `/${encodePathPart(bucket)}/${key.split("/").map(encodePathPart).join("/")}`;
}

function signingKey(secret: string, date: string, region: string): Buffer {
  const dateKey = hmac(`AWS4${secret}`, date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

async function requestObject(
  config: NeonStorageConfig,
  method: "GET" | "PUT" | "DELETE",
  key: string,
  body?: Uint8Array,
  contentType?: string
): Promise<Response> {
  if (!key || key.startsWith("/") || key.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid Neon storage object key");
  }

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = hexHash(body ?? new Uint8Array());
  const url = new URL(config.endpoint);
  url.pathname = canonicalPath(config.bucket, key);

  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) headers["content-type"] = contentType.trim();

  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers).sort()
    .map((name) => `${name}:${headers[name].trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const canonicalRequest = [
    method,
    url.pathname,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${date}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    hexHash(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(config.secretAccessKey, date, config.region))
    .update(stringToSign, "utf8")
    .digest("hex");

  const outgoing = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (name !== "host") outgoing.set(name, value);
  }
  outgoing.set(
    "authorization",
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  );

  const response = await fetch(url, {
    method,
    headers: outgoing,
    body: method === "PUT" ? Buffer.from(body ?? new Uint8Array()) : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = response.status === 403 ? "credential or bucket permission rejected" :
      response.status === 404 ? "bucket or object not found" : `HTTP ${response.status}`;
    throw new Error(`Neon Object Storage ${method} failed (${detail})`);
  }
  return response;
}

export async function putNeonObject(
  config: NeonStorageConfig,
  key: string,
  data: Uint8Array,
  contentType: string
): Promise<void> {
  await requestObject(config, "PUT", key, data, contentType);
}

export async function getNeonObject(config: NeonStorageConfig, key: string): Promise<Uint8Array> {
  const response = await requestObject(config, "GET", key);
  return new Uint8Array(await response.arrayBuffer());
}

export async function deleteNeonObject(config: NeonStorageConfig, key: string): Promise<void> {
  await requestObject(config, "DELETE", key);
}

export function siteObjectKey(siteId: string, deploymentId: string, path: string): string {
  const safePath = path.split("/");
  if (!siteId || !deploymentId || safePath.some((part) => !part || part === "." || part === ".." || part.includes("\\") || part.includes("\0"))) {
    throw new Error("Invalid site storage object identity");
  }
  return `sites/${siteId}/deployments/${deploymentId}/${safePath.join("/")}`;
}

export async function uploadSiteObjects(
  config: NeonStorageConfig,
  siteId: string,
  deploymentId: string,
  files: SiteUploadFile[]
): Promise<Array<{ path: string; storageKey: string }>> {
  const uploaded: Array<{ path: string; storageKey: string }> = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(8, files.length) }, async () => {
    while (next < files.length) {
      const index = next++;
      const file = files[index];
      const storageKey = siteObjectKey(siteId, deploymentId, file.path);
      await putNeonObject(config, storageKey, file.data, file.contentType);
      uploaded.push({ path: file.path, storageKey });
    }
  });
  try {
    await Promise.all(workers);
    return uploaded;
  } catch (error) {
    await Promise.all(uploaded.map(({ storageKey }) => deleteNeonObject(config, storageKey).catch(() => undefined)));
    throw error;
  }
}

export async function deleteSiteObjects(config: NeonStorageConfig, keys: Array<string | null | undefined>): Promise<void> {
  const unique = [...new Set(keys.filter((key): key is string => Boolean(key)))];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, unique.length) }, async () => {
    while (next < unique.length) {
      const key = unique[next++];
      await deleteNeonObject(config, key).catch(() => undefined);
    }
  }));
}

export function isSiteObjectKeyForSite(key: string, siteId: string): boolean {
  const prefix = `sites/${siteId}/deployments/`;
  if (!key.startsWith(prefix)) return false;
  const parts = key.slice(prefix.length).split("/");
  return parts.length >= 2 && parts.every((part) =>
    Boolean(part) && part !== "." && part !== ".." &&
    !part.includes("\\") && !part.includes("\0") &&
    !/[\u0000-\u001f\u007f]/.test(part)
  );
}
