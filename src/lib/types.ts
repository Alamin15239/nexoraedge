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
  price: number;
  premium: boolean;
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
