import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import type { AdminStats, AdminMonthlyPoint } from "@/lib/types";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser || sessionUser.role !== "ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const db = getDb();
  const [customerCount, orderCount, invoices, domains, recentOrdersRaw, customersRaw] =
    await Promise.all([
      db.user.count({ where: { role: "CUSTOMER" } }),
      db.order.count(),
      db.invoice.findMany({ orderBy: { createdAt: "asc" } }),
      db.orderItem.count({ where: { productType: "DOMAIN", status: "ACTIVE" } }),
      db.order.findMany({
        take: 8,
        orderBy: { createdAt: "desc" },
        include: { user: { select: { name: true, email: true } }, items: { select: { id: true } } },
      }),
      db.user.findMany({
        where: { role: "CUSTOMER" },
        take: 20,
        orderBy: { createdAt: "desc" },
        include: { orders: { select: { total: true } } },
      }),
    ]);

  const revenue = Math.round(invoices.reduce((sum, i) => sum + i.amount, 0) * 100) / 100;
  const monthly: AdminMonthlyPoint[] = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const inMonth = invoices.filter((inv) =>
      inv.createdAt.getFullYear() === d.getFullYear() && inv.createdAt.getMonth() === d.getMonth()
    );
    monthly.push({
      month: d.toLocaleString("en-US", { month: "short" }),
      revenue: Math.round(inMonth.reduce((s, inv) => s + inv.amount, 0) * 100) / 100,
      orders: inMonth.length,
    });
  }

  const recentOrders = recentOrdersRaw.map((o) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    total: o.total,
    status: o.status,
    createdAt: o.createdAt.toISOString(),
    customerName: o.user.name,
    customerEmail: o.user.email,
    itemCount: o.items.length,
  }));
  const customers = customersRaw.map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    role: c.role,
    createdAt: c.createdAt.toISOString(),
    orders: c.orders.length,
    spend: Math.round(c.orders.reduce((s, o) => s + o.total, 0) * 100) / 100,
  }));

  const stats: AdminStats = {
    customers: customerCount,
    orders: orderCount,
    revenue,
    activeDomains: domains,
    monthly,
    recentOrders,
    customerList: customers,
  };
  return NextResponse.json(stats);
}
