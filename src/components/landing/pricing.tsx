"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, ShoppingCart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { HOSTING_PLANS, BILLING_TERMS, hostingPrice, hostingTotal, formatUSD, type PlanId } from "@/lib/products";
import { useApp } from "@/store/app";
import { cn } from "@/lib/utils";

export function Pricing() {
  const [termMonths, setTermMonths] = useState(12);
  const { addToCart, openCheckout, openAuth, user } = useApp();

  function order(planId: PlanId, buyNow: boolean) {
    const plan = HOSTING_PLANS.find((p) => p.id === planId)!;
    if (planId !== "free") {
      toast.info("Paid hosting is not available yet", { description: "Checkout will open after payment processing is implemented." });
      return;
    }
    const unit = hostingPrice(planId, termMonths);
    const total = hostingTotal(planId, termMonths);
    const item = {
      key: `hosting:${planId}:${termMonths}`,
      kind: "hosting" as const,
      name: `${plan.name} Web Hosting`,
      planId,
      termMonths,
      unitPrice: unit,
      total,
    };
    addToCart(item);
    if (!user) {
      openAuth("signup");
      toast.info("Create an account to continue", { description: "Your cart is saved." });
      return;
    }
    if (buyNow) openCheckout();
    else
      toast.success(`${plan.name} Web Hosting added to cart`, {
        description: unit === 0 ? "Free forever — no credit card" : `${formatUSD(unit)}/mo × ${termMonths}`,
      });
  }

  return (
    <section id="hosting" className="scroll-mt-24 py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Web hosting that <span className="text-gradient">scales with you</span>
          </h2>
          <p className="mt-4 text-muted-foreground text-lg">
            Start with a free Git-connected static site. Paid plans are previews only while billing and additional hosting services are being built.
          </p>
        </div>

        <div className="mt-8 flex justify-center" role="group" aria-label="Billing term">
          <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1 gap-1">
            {BILLING_TERMS.map((t) => (
              <button
                key={t.months}
                onClick={() => setTermMonths(t.months)}
                aria-pressed={termMonths === t.months}
                className={cn(
                  "rounded-full px-4 sm:px-5 py-2 text-sm font-medium transition-all cursor-pointer",
                  termMonths === t.months
                    ? "bg-gradient-to-r from-violet-600 to-cyan-500 text-white shadow-lg shadow-violet-600/20"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t.label}
                {t.badge && (
                  <span className={cn("ml-2 hidden sm:inline text-[10px] font-bold px-1.5 py-0.5 rounded-full",
                    termMonths === t.months ? "bg-white/20" : "bg-cyan-400/15 text-cyan-300")}>
                    {t.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-12 grid gap-6 sm:grid-cols-2 xl:grid-cols-4 lg:items-stretch">
          {HOSTING_PLANS.map((plan) => {
            const unit = hostingPrice(plan.id, termMonths);
            const total = hostingTotal(plan.id, termMonths);
            return (
              <div
                key={plan.id}
                className={cn(
                  "relative flex flex-col rounded-2xl p-6 sm:p-7",
                  plan.popular
                    ? "gradient-border shadow-2xl shadow-violet-600/10"
                    : "glass-card"
                )}
              >
                {plan.popular && (
                  <Badge className="absolute -top-3 left-1/2 -translate-x-1/2 bg-gradient-to-r from-violet-600 to-cyan-500 text-white border-0 px-3 py-1">
                    Most popular
                  </Badge>
                )}
                {plan.badge && !plan.popular && (
                  <Badge className="absolute -top-3 left-1/2 -translate-x-1/2 bg-gradient-to-r from-emerald-500 to-cyan-500 text-white border-0 px-3 py-1">
                    {plan.badge}
                  </Badge>
                )}
                <h3 className="text-lg font-semibold">{plan.name}</h3>
                {plan.id !== "free" && <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-amber-300">Preview — ordering disabled</p>}
                <p className="mt-1 text-sm text-muted-foreground">{plan.tagline}</p>

                <div className="mt-5 flex items-end gap-1.5">
                  <span className="text-4xl font-extrabold tracking-tight">{plan.id === "free" ? formatUSD(unit) : formatUSD(plan.monthly)}</span>
                  <span className="pb-1 text-sm text-muted-foreground">{plan.id === "free" ? "/mo" : "planned /mo"}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {plan.id === "free" ? "Free preview — no payment required" : "Indicative pricing only; paid checkout is disabled"}
                </p>

                <ul className="mt-6 space-y-2.5 text-sm flex-1">
                  {plan.features.map((f) => (
                    <li key={f} className="flex items-start gap-2.5">
                      <Check className="h-4 w-4 mt-0.5 shrink-0 text-cyan-400" aria-hidden="true" />
                      <span className="text-muted-foreground">{f}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-7 flex gap-2">
                  <Button
                    variant={plan.popular ? "default" : "outline"}
                    disabled={plan.id !== "free"}
                    onClick={() => order(plan.id, false)}
                    className={cn(
                      "flex-1 h-11 font-semibold",
                      plan.popular
                        ? "bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0"
                        : "border-white/15 hover:bg-white/5"
                    )}
                  >
                    {plan.id === "free" ? "Start free preview" : "Coming soon"}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={plan.id !== "free"}
                    onClick={() => order(plan.id, true)}
                    className="h-11 px-3 text-muted-foreground hover:text-foreground"
                    aria-label={`Buy ${plan.name} now`}
                  >
                    <ShoppingCart className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-8 text-center text-sm text-muted-foreground">
          Paid plan prices are indicative and are not currently purchasable. No paid checkout or money-back guarantee is being offered.
        </p>
      </div>
    </section>
  );
}
