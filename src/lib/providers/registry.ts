import { getRuntimeEnv } from "@/lib/runtime-env";
import type { HostingProvider } from "./contract";
import { vercelHostingProvider } from "./vercel";

/**
 * Explicit provider resolution. Credentials alone never enable customer routing.
 * Nexora's existing nexora-static path remains managed by the current pipeline.
 */
export function getHostingProvider(providerId: string): HostingProvider {
  if (providerId === "vercel") {
    if (getRuntimeEnv("NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING") !== "true") {
      throw new Error("Vercel customer hosting is disabled. Enable it only after commercial-plan and account approval.");
    }
    return vercelHostingProvider;
  }
  throw new Error(`Hosting provider "${providerId}" is not enabled or is not supported by the provider registry.`);
}

/** Read-only capability check for admin diagnostics; it does not enable a provider. */
export function isHostingProviderEnabled(providerId: string): boolean {
  return providerId === "vercel"
    && getRuntimeEnv("NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING") === "true";
}
