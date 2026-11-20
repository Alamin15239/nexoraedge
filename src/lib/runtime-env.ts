import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Read Worker variables/secrets at request time.
 *
 * OpenNext exposes Cloudflare runtime variables through process.env when
 * nodejs_compat_populate_process_env is enabled. Keep the request env fallback
 * for values exposed as Worker bindings, and retain process.env for local
 * Node.js development.
 */
export function getRuntimeEnv(name: string): string | undefined {
  const processValue = process.env[name];
  if (typeof processValue === "string" && processValue.length > 0) {
    return processValue;
  }

  try {
    const env = getCloudflareContext().env as Record<string, unknown>;
    const value = env[name];
    if (typeof value === "string" && value.length > 0) return value;
  } catch {
    // No Cloudflare request context in local Node.js development.
  }

  return undefined;
}
