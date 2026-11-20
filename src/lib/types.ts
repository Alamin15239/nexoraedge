/* Shared client-side types */

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: "CUSTOMER" | "ADMIN";
  createdAt: string;
}

export interface DomainResult {
  domain: string;
  tld: string;
  available: boolean;
  status: "available" | "taken" | "unknown";
  checkedVia: "rdap" | "dns" | "rdap+dns";
  price: number;
  premium: boolean;
}

export interface SiteItem {
  id: string;
  subdomain: string;
  name: string;
  repoUrl: string;
  branch: string;
  fileCount: number;
  totalSize: number;
  status: "ACTIVE" | "FAILED" | "BUILDING" | "IMAGE_READY" | "LIVE";
  // Container runtime (phase 2): CONTAINER sites run on AWS Fargate with
  // scale-to-zero; runtimeState tracks the task (STOPPED/STARTING/RUNNING).
  runtime: "STATIC" | "CONTAINER";
  runtimeState: "STOPPED" | "STARTING" | "RUNNING" | null;
  lastError: string | null;
  warnings: string[];
  url: string;
  createdAt: string;
  updatedAt: string;
}

export type DeploymentStatusValue =
  | "QUEUED"
  | "BUILDING"
  | "DEPLOYING"
  | "SUCCESS"
  | "IMAGE_READY"
  | "LIVE"
  | "FAILED"
  | "CANCELED";

export type SiteDomainStatus = "PENDING" | "VERIFIED" | "ACTIVE" | "FAILED";

export interface SiteDomainItem {
  id: string;
  siteId: string;
  domain: string;
  status: SiteDomainStatus;
  verificationToken: string;
  recordType: "CNAME" | "TXT" | null;
  dnsError: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface SiteEnvVarItem {
  id: string;
  siteId: string;
  key: string;
  value: string;
  isSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentItem {
  id: string;
  siteId: string;
  owner: string;
  repo: string;
  repoUrl: string;
  branch: string;
  commitSha: string | null;
  commitMessage: string | null;
  status: DeploymentStatusValue;
  error: string | null;
  // OCI container builds: set when status is IMAGE_READY.
  imageRef: string | null;
  imageDigest: string | null;
  fileCount: number;
  totalSize: number;
  warnings: string[];
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  siteSubdomain: string | null;
  siteName: string | null;
  url: string | null;
}

export interface DeploymentLogLine {
  id: number;
  level: "info" | "warn" | "error" | "step";
  message: string;
  createdAt: string;
}

export interface GithubRepoItem {
  name: string;
  fullName: string;
  isPrivate: boolean;
  description: string | null;
  language: string | null;
  stars: number;
  fork: boolean;
  defaultBranch: string;
  pushedAt: string | null;
}

export interface GithubAccountItem {
  login: string;
  hasPrivateAccess: boolean;
}

export interface ServiceItem {
  id: string;
  productType: "HOSTING" | "DOMAIN";
  productName: string;
  plan: string | null;
  termMonths: number;
  price: number;
  status: string;
  renewsAt: string | null;
  createdAt: string;
  orderNumber: string;
}

export interface InvoiceItem {
  id: string;
  number: string;
  amount: number;
  status: string;
  createdAt: string;
  orderNumber: string | null;
}

export interface CartItem {
  key: string;
  kind: "hosting" | "domain";
  name: string;
  planId?: string;
  tld?: string;
  domainName?: string;
  termMonths: number;
  unitPrice: number;
  total: number;
}

export interface CheckoutResult {
  orderNumber: string;
  invoiceNumber: string;
  total: number;
}

export interface AdminMonthlyPoint {
  month: string;
  revenue: number;
  orders: number;
}

export interface AdminStats {
  customers: number;
  orders: number;
  revenue: number;
  activeDomains: number;
  monthly: AdminMonthlyPoint[];
  recentOrders: {
    id: string;
    orderNumber: string;
    total: number;
    status: string;
    createdAt: string;
    customerName: string;
    customerEmail: string;
    itemCount: number;
  }[];
  customerList: {
    id: string;
    name: string;
    email: string;
    role: string;
    createdAt: string;
    orders: number;
    spend: number;
  }[];
}
