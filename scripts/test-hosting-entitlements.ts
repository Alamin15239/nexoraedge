import {
  getHostingEntitlement,
  HOSTING_PLAN_SITE_LIMITS,
  HostingEntitlementError,
  assertStorageQuota,
} from "../src/lib/hosting-entitlements";

const expected = { free: 1, starter: 1, business: 25, pro: 100 } as const;
if (JSON.stringify(HOSTING_PLAN_SITE_LIMITS) !== JSON.stringify(expected)) {
  throw new Error("Hosting plan site limits do not match the published plan catalog.");
}
for (const [plan, maxSites] of Object.entries(expected)) {
  const actual = getHostingEntitlement(plan);
  const storageGb = actual ? actual.maxStorageBytes / 1024 ** 3 : 0;
  const expectedStorageGb = ({ free: 1, starter: 10, business: 25, pro: 50 } as const)[plan as keyof typeof expected];
  if (!actual || actual.plan !== plan || actual.maxSites !== maxSites || storageGb !== expectedStorageGb) {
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

assertStorageQuota(100, 50, 150);
let quotaRejected = false;
try { assertStorageQuota(100, 51, 150); } catch { quotaRejected = true; }
if (!quotaRejected) throw new Error("Storage quota must reject usage above the plan limit.");
let invalidUsageRejected = false;
try { assertStorageQuota(-1, 0, 100); } catch { invalidUsageRejected = true; }
if (!invalidUsageRejected) throw new Error("Invalid storage usage must fail closed.");
console.log("Storage quota boundary tests passed.");
