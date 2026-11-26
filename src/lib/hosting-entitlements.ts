import type { Prisma, PrismaClient } from "@prisma/client";
import { SiteError, SITE_LIMITS } from "@/lib/sites";

/** Storage ceilings match the currently enforced static publisher limits. */
export const HOSTING_PLAN_LIMITS = {
  free: { sites: 1, storageBytes: 1 * SITE_LIMITS.maxTotalBytes },
  starter: { sites: 1, storageBytes: 1 * SITE_LIMITS.maxTotalBytes },
  business: { sites: 25, storageBytes: 25 * SITE_LIMITS.maxTotalBytes },
  pro: { sites: 100, storageBytes: 100 * SITE_LIMITS.maxTotalBytes },
} as const;

export const HOSTING_PLAN_SITE_LIMITS = {
  free: HOSTING_PLAN_LIMITS.free.sites,
  starter: HOSTING_PLAN_LIMITS.starter.sites,
  business: HOSTING_PLAN_LIMITS.business.sites,
  pro: HOSTING_PLAN_LIMITS.pro.sites,
} as const;

export type HostingPlanId = keyof typeof HOSTING_PLAN_LIMITS;

export interface HostingEntitlement {
  plan: HostingPlanId;
  maxSites: number;
  maxStorageBytes: number;
}

export class HostingEntitlementError extends Error {
  readonly code = "HOSTING_PLAN_REQUIRED";

  constructor(message = "An active hosting plan is required before you can deploy a website.") {
    super(message);
    this.name = "HostingEntitlementError";
  }
}

export function getHostingEntitlement(plan: string | null | undefined): HostingEntitlement | null {
  if (!plan || !Object.prototype.hasOwnProperty.call(HOSTING_PLAN_LIMITS, plan)) return null;
  const planId = plan as HostingPlanId;
  return {
    plan: planId,
    maxSites: HOSTING_PLAN_LIMITS[planId].sites,
    maxStorageBytes: HOSTING_PLAN_LIMITS[planId].storageBytes,
  };
}

/** Only a paid order with an active hosting line item grants deployment access. */
export async function getActiveHostingEntitlement(
  db: Pick<PrismaClient, "orderItem">,
  userId: string,
  now = new Date()
): Promise<HostingEntitlement> {
  const item = await db.orderItem.findFirst({
    where: {
      productType: "HOSTING",
      status: "ACTIVE",
      plan: { in: Object.keys(HOSTING_PLAN_LIMITS) },
      order: { userId, status: "PAID" },
      OR: [{ renewsAt: null }, { renewsAt: { gt: now } }],
    },
    select: { plan: true },
    orderBy: { createdAt: "desc" },
  });

  const entitlement = getHostingEntitlement(item?.plan);
  if (!entitlement) throw new HostingEntitlementError();
  return entitlement;
}

export function assertStorageQuota(usedBytes: number, incomingBytes: number, limitBytes: number): void {
  if (
    !Number.isSafeInteger(usedBytes) || usedBytes < 0 ||
    !Number.isSafeInteger(incomingBytes) || incomingBytes < 0 ||
    !Number.isSafeInteger(limitBytes) || limitBytes < 0
  ) {
    throw new SiteError("Storage usage could not be validated; publication was stopped safely.");
  }
  if (usedBytes + incomingBytes > limitBytes) {
    const usedGb = (usedBytes / 1024 ** 3).toFixed(2);
    const incomingGb = (incomingBytes / 1024 ** 3).toFixed(2);
    const limitGb = (limitBytes / 1024 ** 3).toFixed(2);
    throw new SiteError(
      `This deployment would exceed your hosting plan's storage allowance (${usedGb} GB used + ${incomingGb} GB new; ${limitGb} GB maximum).`
    );
  }
}

/** Enforce account-wide stored bytes atomically for Nexora-managed site storage. */
export async function assertAccountStorageQuota(
  tx: Prisma.TransactionClient,
  userId: string,
  siteId: string,
  incomingBytes: number
): Promise<void> {
  await tx.$queryRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", userId);
  const entitlement = await getActiveHostingEntitlement(tx, userId);
  const usage = await tx.site.aggregate({
    where: { userId, id: { not: siteId } },
    _sum: { totalSize: true },
  });
  assertStorageQuota(usage._sum.totalSize ?? 0, incomingBytes, entitlement.maxStorageBytes);
}
