import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import type { ServiceItem } from "@/lib/types";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getDb();
  const items = await db.orderItem.findMany({
    where: { order: { userId: sessionUser.id } },
    include: { order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "desc" },
  });

  const services: ServiceItem[] = items.map((i) => ({
    id: i.id,
    productType: i.productType as "HOSTING" | "DOMAIN",
    productName: i.productName,
    plan: i.plan,
    termMonths: i.termMonths,
    price: i.price,
    status: i.status,
    renewsAt: i.renewsAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
    orderNumber: i.order.orderNumber,
  }));

  return NextResponse.json({ services });
}
