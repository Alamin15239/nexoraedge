import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Read secrets from the active Cloudflare request environment.
 * Fall back to process.env for local Node.js development and tests.
 */
export function getRuntimeEnv(name: string): string | undefined {
  try {
    const env = getCloudflareContext().env as Record<string, unknown>;
    const value = env[name];
    if (typeof value === "string" && value.length > 0) return value;
  } catch {
    // No Cloudflare request context in local Node.js development.
  }
  const localValue = process.env[name];
  return typeof localValue === "string" && localValue.length > 0 ? localValue : undefined;
}
