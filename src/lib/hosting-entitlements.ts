import type { PrismaClient } from "@prisma/client";

export const HOSTING_PLAN_SITE_LIMITS = {
  free: 1,
  starter: 1,
  business: 25,
  pro: 100,
} as const;

export type HostingPlanId = keyof typeof HOSTING_PLAN_SITE_LIMITS;

export interface HostingEntitlement {
  plan: HostingPlanId;
  maxSites: number;
}

export class HostingEntitlementError extends Error {
  readonly code = "HOSTING_PLAN_REQUIRED";

  constructor(message = "An active hosting plan is required before you can deploy a website.") {
    super(message);
    this.name = "HostingEntitlementError";
  }
}

export function getHostingEntitlement(plan: string | null | undefined): HostingEntitlement | null {
  if (!plan || !Object.prototype.hasOwnProperty.call(HOSTING_PLAN_SITE_LIMITS, plan)) return null;
  const planId = plan as HostingPlanId;
  return { plan: planId, maxSites: HOSTING_PLAN_SITE_LIMITS[planId] };
}

/** Only a paid order with an active hosting line item grants deployment access. */
export async function getActiveHostingEntitlement(
  db: PrismaClient,
  userId: string,
  now = new Date()
): Promise<HostingEntitlement> {
  const item = await db.orderItem.findFirst({
    where: {
      productType: "HOSTING",
      status: "ACTIVE",
      plan: { in: Object.keys(HOSTING_PLAN_SITE_LIMITS) },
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
