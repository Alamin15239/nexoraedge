import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import type { InvoiceItem } from "@/lib/types";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const invoices = await db.invoice.findMany({
    where: { userId: sessionUser.id },
    include: { user: { select: { id: true } } },
    orderBy: { createdAt: "desc" },
  });

  const orderIds = invoices.map((i) => i.orderId).filter((x): x is string => !!x);
  const orders = await db.order.findMany({
    where: { id: { in: orderIds } },
    select: { id: true, orderNumber: true },
  });
  const orderMap = new Map(orders.map((o) => [o.id, o.orderNumber]));

  const list: InvoiceItem[] = invoices.map((i) => ({
    id: i.id,
    number: i.number,
    amount: i.amount,
    status: i.status,
    createdAt: i.createdAt.toISOString(),
    orderNumber: i.orderId ? (orderMap.get(i.orderId) ?? null) : null,
  }));

  return NextResponse.json({ invoices: list });
}
