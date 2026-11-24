import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const db = getDb();
  const sites = await db.site.findMany({
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true, name: true, subdomain: true, status: true, hostingProvider: true,
      providerProjectId: true, providerProjectName: true, fileCount: true, totalSize: true,
      updatedAt: true,
      user: { select: { email: true, name: true } },
      domains: { select: { domain: true, status: true }, orderBy: { createdAt: "desc" } },
      deployments: {
        where: { hostingProvider: "vercel" },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, status: true, providerStatus: true, providerDeploymentUrl: true, providerDeploymentId: true, providerTarget: true, hostingProvider: true, createdAt: true },
      },
    },
  });
  return NextResponse.json({
    sites: sites.map((site) => ({
      ...site,
      updatedAt: site.updatedAt.toISOString(),
      domains: site.domains.map((domain) => ({ ...domain })),
      deployments: site.deployments.map((deployment) => ({ ...deployment, createdAt: deployment.createdAt.toISOString() })),
    })),
    limit: 100,
    provisioningEnabled: process.env.NEXORA_ENABLE_VERCEL_PROJECT_PROVISIONING === "true",
    customerHostingEnabled: process.env.NEXORA_ENABLE_VERCEL_CUSTOMER_HOSTING === "true",
  });
}
