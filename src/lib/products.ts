/* NexoraEdge product catalog — shared by landing page, cart and checkout server-side pricing */

export type PlanId = "free" | "starter" | "business" | "pro";

export interface HostingPlan {
  id: PlanId;
  name: string;
  tagline: string;
  monthly: number;
  popular?: boolean;
  badge?: string;
  specs: { sites: string; storage: string; bandwidth: string; databases: string };
  features: string[];
}

export const HOSTING_PLANS: HostingPlan[] = [
  {
    id: "free",
    name: "Free",
    tagline: "Host your first site for $0",
    monthly: 0,
    badge: "Free forever",
    specs: { sites: "1 website", storage: "6 MB per site", bandwidth: "Not metered", databases: "Not available" },
    features: [
      "1 website",
      "Static website deployment (prototype limits apply)",
      "Up to 6 MB published files per website",
      "100 KB maximum per file; 400 files per website",
      "Bandwidth is not currently metered",
      "Managed databases and email are not available",
    ],
  },
  {
    id: "starter",
    name: "Starter",
    tagline: "Perfect for your first website",
    monthly: 2.99,
    specs: { sites: "1 website", storage: "6 MB per site", bandwidth: "Not metered", databases: "Not available" },
    features: [
      "1 website",
      "Static website deployment (prototype limits apply)",
      "Up to 6 MB published files per website",
      "100 KB maximum per file; 400 files per website",
      "Bandwidth is not currently metered",
      "Managed databases, email and backups are not available",
    ],
  },
  {
    id: "business",
    name: "Business",
    tagline: "For growing sites & online stores",
    monthly: 5.99,
    popular: true,
    specs: { sites: "25 websites", storage: "6 MB per site", bandwidth: "Not metered", databases: "Not available" },
    features: [
      "25 websites",
      "Static website deployment (prototype limits apply)",
      "Up to 6 MB published files per website",
      "100 KB maximum per file; 400 files per website",
      "Bandwidth is not currently metered",
      "Managed databases, email, backups and CDN are not available",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    tagline: "Maximum power for serious projects",
    monthly: 9.99,
    specs: { sites: "100 websites", storage: "6 MB per site", bandwidth: "Not metered", databases: "Not available" },
    features: [
      "100 websites",
      "Static website deployment (prototype limits apply)",
      "Up to 6 MB published files per website",
      "100 KB maximum per file; 400 files per website",
      "Bandwidth is not currently metered",
      "Managed databases, email, backups, Redis and WAF are not available",
    ],
  },
];

export interface BillingTerm {
  months: number;
  discount: number; // 0..1
  label: string;
  badge?: string;
}

export const BILLING_TERMS: BillingTerm[] = [
  { months: 1, discount: 0, label: "1 month" },
  { months: 12, discount: 0.4, label: "12 months", badge: "Save 40%" },
  { months: 24, discount: 0.55, label: "24 months", badge: "Save 55%" },
];

export function hostingPrice(planId: PlanId, months: number): number {
  const plan = HOSTING_PLANS.find((p) => p.id === planId);
  if (!plan) return 0;
  if (plan.monthly === 0) return 0; // free plan — always $0 regardless of term
  const term = BILLING_TERMS.find((t) => t.months === months) ?? BILLING_TERMS[0];
  return round2(plan.monthly * (1 - term.discount));
}

export function hostingTotal(planId: PlanId, months: number): number {
  return round2(hostingPrice(planId, months) * months);
}

export interface TldPrice {
  tld: string;
  price: number;
  note?: string;
}

export const TLDS: TldPrice[] = [
  { tld: ".com", price: 10.99, note: "The world's default" },
  { tld: ".digital", price: 24.99, note: "Built for brands like yours" },
  { tld: ".net", price: 12.99 },
  { tld: ".org", price: 11.99 },
  { tld: ".io", price: 39.99, note: "Tech & startups" },
  { tld: ".ai", price: 59.99, note: "AI products" },
  { tld: ".store", price: 3.99 },
  { tld: ".online", price: 1.99 },
  { tld: ".tech", price: 4.99 },
  { tld: ".cloud", price: 8.99 },
  { tld: ".site", price: 2.99 },
  { tld: ".xyz", price: 1.99 },
];

export function tldPrice(tld: string): number {
  return TLDS.find((t) => t.tld === tld)?.price ?? 12.99;
}

/* ---------- Domain search mock (deterministic, shared by API routes) ---------- */

/** Well-known names that are always taken */
const RESERVED = new Set([
  "google", "facebook", "youtube", "amazon", "apple", "microsoft", "netflix",
  "twitter", "x", "instagram", "tiktok", "openai", "chatgpt", "hostinger",
  "godaddy", "namecheap", "nexoraedge", "nexora", "wikipedia",
  "reddit", "linkedin", "github", "stackoverflow", "binance", "paypal",
]);

/** Deterministic pseudo-random hash so availability is stable per name */
function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function sanitizeDomainQuery(q: string): string {
  return q
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/^https?:\/\//, "")
    .split(".")[0]
    .replace(/[^a-z0-9-]/g, "");
}

export function isDomainAvailable(name: string, tld: string): boolean {
  return !RESERVED.has(name) && hashInt(`${name}:${tld}`) % 100 >= 25;
}

function premiumMultiplier(name: string): number {
  if (name.length <= 3) return 250;
  if (name.length === 4) return 60;
  if (name.length === 5) return 15;
  if (name.length === 6) return 4;
  return 1;
}

export function isPremiumDomain(name: string): boolean {
  return premiumMultiplier(name) > 1;
}

function to99(n: number): number {
  return round2(Math.floor(n) + 0.99);
}

/** Price for registering `name` under `tld` (premium names get a multiplier) */
export function domainPrice(name: string, tld: string): number {
  if (isPremiumDomain(name)) return to99(tldPrice(tld) * premiumMultiplier(name));
  return tldPrice(tld);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function formatUSD(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
