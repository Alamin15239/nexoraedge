import {
  getHostingEntitlement,
  HOSTING_PLAN_SITE_LIMITS,
  HostingEntitlementError,
  assertStorageQuota,
} from "../src/lib/hosting-entitlements";
import { SITE_LIMITS } from "../src/lib/sites";
import { HOSTING_PLANS } from "../src/lib/products";
import { readFileSync } from "node:fs";

const expected = { free: 1, starter: 1, business: 25, pro: 100 } as const;
if (JSON.stringify(HOSTING_PLAN_SITE_LIMITS) !== JSON.stringify(expected)) {
  throw new Error("Hosting plan site limits do not match the published plan catalog.");
}
for (const [plan, maxSites] of Object.entries(expected)) {
  const actual = getHostingEntitlement(plan);
  if (!actual || actual.plan !== plan || actual.maxSites !== maxSites || actual.maxStorageBytes !== maxSites * SITE_LIMITS.maxTotalBytes) {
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

for (const plan of HOSTING_PLANS) {
  if (plan.specs.storage !== "6 MB per site" || plan.specs.bandwidth !== "Not metered" || plan.specs.databases !== "Not available") {
    throw new Error(`Plan catalog overstates an unavailable resource for ${plan.id}`);
  }
  const forbiddenClaims = ["NVMe-powered", "Unmetered traffic", "monthly traffic included", "email mailbox included", "dedicated IP included", "daily backups included", "weekly backups included", "Redis available", "Redis support", "WAF included", "WAF available"];
  const catalogText = [...plan.features, plan.tagline, ...Object.values(plan.specs)].join(" ").toLowerCase();
  for (const claim of forbiddenClaims) {
    if (catalogText.includes(claim.toLowerCase())) throw new Error(`Unsupported hosting claim "${claim}" remains in ${plan.id}`);
  }
}
console.log("Hosting catalog capability-claim tests passed.");

const landingFiles = [
  "src/components/landing/hero.tsx",
  "src/components/landing/features.tsx",
  "src/components/landing/pricing.tsx",
  "src/components/landing/faq.tsx",
  "src/components/landing/domains-section.tsx",
  "src/components/landing/cta-band.tsx",
].map((path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const landingCopy = landingFiles.join("\\n").toLowerCase();
for (const unsupported of [
  "nvme-powered hosting",
  "global cdn",
  "unmetered traffic",
  "daily backups",
  "24/7 expert support",
  "30-day money-back guarantee",
  "1 gb of nvme storage",
  "free dns management",
  "zero downtime",
  "free whois",
  "search availability across 12 extensions",
  "30-day money-back guarantee",
  "launch your website",
]) {
  if (landingCopy.includes(unsupported)) {
    throw new Error(`Unsupported public marketing claim remains: ${unsupported}`);
  }
}
if (!landingFiles[0].includes("development preview") || !landingFiles[2].includes("disabled={plan.id !== \"free\"}")) {
  throw new Error("Landing page must clearly identify preview status and disable paid plan orders.");
}
console.log("Public preview messaging tests passed.");
