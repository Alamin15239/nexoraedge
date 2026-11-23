import type { PrismaClient } from "@prisma/client";
import { getHostingProvider } from "./registry";

interface PublishFile { data: Uint8Array; contentType: string }

/** Submit an already-built static snapshot to the explicitly assigned provider. */
export async function submitProviderStaticFiles(
  db: PrismaClient,
  siteId: string,
  deploymentId: string,
  files: Map<string, PublishFile>,
): Promise<boolean> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, subdomain: true, hostingProvider: true, providerProjectId: true, providerProjectName: true },
  });
  if (!site || site.hostingProvider === "nexora-static") return false;
  const provider = getHostingProvider(site.hostingProvider);
  if (!site.providerProjectId) throw new Error("The assigned hosting provider project has not been provisioned.");
  if (!files.size) throw new Error("The static build produced no deployable files.");

  const deployment = await db.deployment.findUnique({
    where: { id: deploymentId },
    select: { status: true, hostingProvider: true },
  });
  if (!deployment || deployment.status !== "DEPLOYING" || deployment.hostingProvider !== site.hostingProvider) {
    throw new Error("Deployment state changed before provider submission.");
  }

  const totalSize = [...files.values()].reduce((sum, file) => sum + file.data.byteLength, 0);
  const remote = await provider.deployStaticFiles({
    projectId: site.providerProjectId,
    projectName: site.providerProjectName ?? site.subdomain,
    files: [...files.entries()].map(([path, file]) => ({ path, content: file.data })),
    // Stage on the immutable preview URL; status sync promotes only after
    // a successful smoke test.
    target: "preview",
  });
  if (!remote.id || !remote.url) throw new Error("The hosting provider did not return a deployment ID and URL.");
  const candidate = remote.url.startsWith("https://") || remote.url.startsWith("http://") ? remote.url : `https://${remote.url}`;
  let deploymentUrl: string;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("invalid URL");
    deploymentUrl = parsed.toString();
  } catch {
    throw new Error("The hosting provider returned an invalid deployment URL.");
  }

  const saved = await db.deployment.updateMany({
    where: { id: deploymentId, status: "DEPLOYING", hostingProvider: site.hostingProvider },
    data: {
      providerDeploymentId: remote.id,
      providerDeploymentUrl: deploymentUrl,
      providerStatus: remote.readyState.slice(0, 80),
      providerTarget: remote.target ?? "preview",
      lastProviderSyncAt: null,
      fileCount: files.size,
      totalSize,
    },
  });
  if (!saved.count) throw new Error("Provider deployment was created but Nexora could not record its status.");
  await db.deploymentLog.create({
    data: { deploymentId, level: "info", message: `Provider deployment submitted: ${remote.id}. Waiting for provider readiness.` },
  });
  return true;
}
