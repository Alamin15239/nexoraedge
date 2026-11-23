import { getRuntimeEnv } from "@/lib/runtime-env";
import type { HostingProvider } from "./contract";
import { vercelHostingProvider } from "./vercel";

/**
 * Customer deployment routing requires its own explicit approval gate.
 * Provider credentials alone never activate customer hosting.
 */
export function getHostingProvider(providerId: string): HostingProvider {
  if (providerId === "vercel") {
    if (!isHostingProviderEnabled(providerId)) {
      throw new Error("Vercel customer hosting is disabled. Enable it only after commercial-plan and account approval.");
    }
    return vercelHostingProvider;
  }
  throw new Error(`Hosting provider "${providerId}" is not enabled or is not supported by the provider registry.`);
}

export function isHostingProviderEnabled(providerId: string): boolean {
  return providerId === "vercel"
    && getRuntimeEnv("NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING") === "true";
}

/** Separate admin-only gate for creating an empty provider project; this never enables deployments. */
export function getHostingProviderForProjectProvisioning(providerId: string): HostingProvider {
  if (providerId !== "vercel") {
    throw new Error(`Hosting provider "${providerId}" is not supported for project provisioning.`);
  }
  if (getRuntimeEnv("NEXORA_ENABLE_VERCEL_PROJECT_PROVISIONING") !== "true") {
    throw new Error("Vercel project provisioning is disabled.");
  }
  return vercelHostingProvider;
}

export function isHostingProjectProvisioningEnabled(providerId: string): boolean {
  return providerId === "vercel"
    && getRuntimeEnv("NEXORA_ENABLE_VERCEL_PROJECT_PROVISIONING") === "true";
}
