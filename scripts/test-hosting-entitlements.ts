import {
  getHostingEntitlement,
  HOSTING_PLAN_SITE_LIMITS,
  HostingEntitlementError,
} from "../src/lib/hosting-entitlements";

const expected = { free: 1, starter: 1, business: 25, pro: 100 } as const;
if (JSON.stringify(HOSTING_PLAN_SITE_LIMITS) !== JSON.stringify(expected)) {
  throw new Error("Hosting plan site limits do not match the published plan catalog.");
}
for (const [plan, maxSites] of Object.entries(expected)) {
  const actual = getHostingEntitlement(plan);
  if (!actual || actual.plan !== plan || actual.maxSites !== maxSites) {
    throw new Error(`Incorrect entitlement for ${plan}`);
  }
}
for (const invalidPlan of [null, undefined, "", "enterprise", "OWNER"]) {
  if (getHostingEntitlement(invalidPlan)) {
    throw new Error(`Unexpected entitlement granted for ${String(invalidPlan)}`);
  }
}
const missingPlanError = new HostingEntitlementError();
if (missingPlanError.code !== "HOSTING_PLAN_REQUIRED") {
  throw new Error("Missing-plan error code is not stable.");
}
console.log("Hosting entitlement tests passed (all plan limits and invalid-plan cases).");
