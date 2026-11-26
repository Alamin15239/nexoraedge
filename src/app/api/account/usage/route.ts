import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getActiveHostingEntitlement, HostingEntitlementError } from "@/lib/hosting-entitlements";
import { SITE_LIMITS } from "@/lib/sites";

export const dynamic = "force-dynamic";

/** Account-scoped resource usage; only measured resources are reported as available. */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const db = getDb();
    const [sitesUsed, storage, entitlementResult] = await Promise.all([
      db.site.count({ where: { userId: sessionUser.id } }),
      db.siteFile.aggregate({
        where: { site: { userId: sessionUser.id, hostingProvider: "nexora-static" } },
        _sum: { size: true },
      }),
      getActiveHostingEntitlement(db, sessionUser.id).then(
        (entitlement) => ({ entitlement, active: true as const }),
        (error) => {
          if (error instanceof HostingEntitlementError) return { entitlement: null, active: false as const };
          throw error;
        }
      ),
    ]);

    const storageUsedBytes = storage._sum.size ?? 0;
    const storageLimitBytes = entitlementResult.entitlement?.maxStorageBytes ?? null;
    const siteLimit = entitlementResult.entitlement?.maxSites ?? null;

    return NextResponse.json({
      plan: {
        active: entitlementResult.active,
        id: entitlementResult.entitlement?.plan ?? null,
      },
      sites: {
        used: sitesUsed,
        limit: siteLimit,
        remaining: siteLimit === null ? null : Math.max(0, siteLimit - sitesUsed),
      },
      storage: {
        usedBytes: storageUsedBytes,
        limitBytes: storageLimitBytes,
        remainingBytes: storageLimitBytes === null ? null : Math.max(0, storageLimitBytes - storageUsedBytes),
        measured: true,
        perSiteLimitBytes: SITE_LIMITS.maxTotalBytes,
        maxFileBytes: SITE_LIMITS.maxFileBytes,
        maxFilesPerSite: SITE_LIMITS.maxFiles,
        scope: "Files published to NexoraEdge-managed static site storage.",
      },
      bandwidth: {
        measured: false,
        status: "NOT_METERED",
        message: "Monthly traffic usage is not currently measured.",
      },
      databases: {
        provisioned: false,
        status: "NOT_PROVISIONED",
        message: "Managed database provisioning is not currently available.",
      },
      measuredAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("account usage error", error);
    return NextResponse.json({ error: "Could not load account usage." }, { status: 500 });
  }
}
