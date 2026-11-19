import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { hostingTotal, HOSTING_PLANS, TLDS, round2, domainPrice, isDomainAvailable } from "@/lib/products";
import type { CheckoutResult } from "@/lib/types";

const itemSchema = z.object({
  kind: z.enum(["hosting", "domain"]),
  planId: z.enum(["free", "starter", "business", "pro"]).optional(),
  tld: z.string().optional(),
  domainName: z.string().optional(),
  termMonths: z.number().int().min(1).max(24),
});

const cardSchema = z.object({
  name: z.string().trim().min(2, "Enter the cardholder name").max(80),
  number: z.string().regex(/^[0-9 ]{12,23}$/, "Enter a valid card number"),
  expiry: z.string().regex(/^(0[1-9]|1[0-2])\/\d{2}$/, "Use MM/YY format"),
  cvc: z.string().regex(/^\d{3,4}$/, "CVC must be 3 or 4 digits"),
});

const schema = z.object({
  items: z.array(itemSchema).min(1, "Your cart is empty").max(20),
  // Card is only required for orders that actually cost money (free plan = no card)
  card: cardSchema.optional(),
});

const PLAN_NAMES: Record<string, string> = {
  free: "Free Web Hosting",
  starter: "Starter Web Hosting",
  business: "Business Web Hosting",
  pro: "Pro Web Hosting",
};

function makeOrderNumber(): string {
  return `NE-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 89999)}`;
}

async function makeInvoiceNumber(): Promise<string> {
  const year = new Date().getFullYear();
  for (let i = 0; i < 50; i++) {
    const candidate = `INV-${year}-${String(Math.floor(1 + Math.random() * 9999)).padStart(4, "0")}`;
    const exists = await db.invoice.findUnique({ where: { number: candidate } });
    if (!exists) return candidate;
  }
  return `INV-${year}-${Date.now()}`;
}

export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser();
  if (!sessionUser) {
    return NextResponse.json({ error: "Please sign in to complete your order" }, { status: 401 });
  }

  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid checkout data" },
        { status: 400 }
      );
    }
    const { items, card } = parsed.data;

    // Server-side pricing — never trust client-computed totals
    const priced: {
      productType: "HOSTING" | "DOMAIN";
      productName: string;
      plan: string | null;
      termMonths: number;
      price: number;
    }[] = [];

    for (const item of items) {
      if (item.kind === "hosting") {
        const plan = HOSTING_PLANS.find((p) => p.id === item.planId);
        if (!plan) return NextResponse.json({ error: "Unknown hosting plan" }, { status: 400 });
        priced.push({
          productType: "HOSTING",
          productName: PLAN_NAMES[plan.id],
          plan: plan.id,
          termMonths: item.termMonths,
          price: hostingTotal(plan.id, item.termMonths),
        });
      } else {
        if (!item.domainName || !item.tld) {
          return NextResponse.json({ error: "Missing domain details" }, { status: 400 });
        }
        const tld = TLDS.find((t) => t.tld === item.tld);
        if (!tld) return NextResponse.json({ error: "Unknown TLD" }, { status: 400 });
        const domainName = item.domainName.toLowerCase();
        const bareName = domainName.replace(tld.tld, "");
        if (!isDomainAvailable(bareName, tld.tld)) {
          return NextResponse.json({ error: `${domainName} is no longer available` }, { status: 409 });
        }
        priced.push({
          productType: "DOMAIN",
          productName: domainName,
          plan: null,
          termMonths: 12,
          price: domainPrice(bareName, tld.tld),
        });
      }
    }

    const total = round2(priced.reduce((sum, p) => sum + p.price, 0));

    // Card details are mandatory unless the order is completely free
    if (total > 0 && !card) {
      return NextResponse.json({ error: "Payment details required" }, { status: 400 });
    }

    const order = await db.$transaction(async (tx) => {
      let orderNumber = makeOrderNumber();
      for (let i = 0; i < 10; i++) {
        const exists = await tx.order.findUnique({ where: { orderNumber } });
        if (!exists) break;
        orderNumber = makeOrderNumber();
      }

      const created = await tx.order.create({
        data: {
          orderNumber,
          userId: sessionUser.id,
          total,
          status: "PAID",
          items: {
            create: priced.map((p) => {
              // $0 items (free hosting plan) never renew; paid items renew in 12 months
              const renewsAt = p.price > 0 ? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) : null;
              return {
                productType: p.productType,
                productName: p.productName,
                plan: p.plan,
                termMonths: p.termMonths,
                price: p.price,
                status: "ACTIVE",
                renewsAt,
              };
            }),
          },
        },
        include: { items: true },
      });

      const invoiceNumber = await makeInvoiceNumber();
      await tx.invoice.create({
        data: {
          number: invoiceNumber,
          userId: sessionUser.id,
          orderId: created.id,
          amount: total,
          status: "PAID",
        },
      });

      return { order: created, invoiceNumber };
    });

    // Card details were validated above; nothing else to do for the mock gateway
    void card;

    const result: CheckoutResult = {
      orderNumber: order.order.orderNumber,
      invoiceNumber: order.invoiceNumber,
      total,
    };
    return NextResponse.json(result);
  } catch (e) {
    console.error("checkout error", e);
    return NextResponse.json({ error: "Payment could not be processed. Please try again." }, { status: 500 });
  }
}
