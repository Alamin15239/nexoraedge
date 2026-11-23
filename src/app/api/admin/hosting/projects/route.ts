import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getHostingProviderForProjectProvisioning } from "@/lib/providers/registry";

export const dynamic = "force-dynamic";

/**
 * Admin-only, explicitly gated creation of an empty provider project.
 * This stores project metadata but deliberately leaves hostingProvider as
 * nexora-static, so existing customer deployments cannot be rerouted here.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { siteId?: string };
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
  if (!siteId || siteId.length > 128) {
    return NextResponse.json({ error: "A valid siteId is required" }, { status: 400 });
  }

  const db = getDb();
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, name: true, subdomain: true, hostingProvider: true, providerProjectId: true },
  });
  if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
  if (site.providerProjectId) {
    return NextResponse.json({ projectId: site.providerProjectId, alreadyProvisioned: true });
  }
  if (site.hostingProvider !== "nexora-static") {
    return NextResponse.json({ error: "This site is already assigned to another hosting provider" }, { status: 409 });
  }

  let provider;
  try { provider = getHostingProviderForProjectProvisioning("vercel"); } catch {
    return NextResponse.json({ error: "Provider project provisioning is disabled" }, { status: 403 });
  }

  try {
    const suffix = site.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-12);
    const project = await provider.createProject({
      name: `nx-${site.subdomain.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 70)}-${suffix}`,
      framework: null,
      rootDirectory: null,
    });
    const saved = await db.site.updateMany({
      where: { id: site.id, providerProjectId: null, hostingProvider: "nexora-static" },
      data: { providerProjectId: project.id, providerProjectName: project.name },
    });
    if (!saved.count) {
      return NextResponse.json({ error: "Project was created but the site changed concurrently; contact an administrator before retrying" }, { status: 409 });
    }
    return NextResponse.json({ projectId: project.id, projectName: project.name, alreadyProvisioned: false }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Could not provision the provider project. Check provider connectivity and permissions." }, { status: 502 });
  }
}
