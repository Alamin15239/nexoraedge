"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Loader2, CreditCard, Lock, Trash2, PartyPopper, ArrowRight } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useApp } from "@/store/app";
import { formatUSD, BILLING_TERMS } from "@/lib/products";
import type { CheckoutResult } from "@/lib/types";
import { cn } from "@/lib/utils";

export function CheckoutDialog() {
  const {
    checkoutOpen, checkoutStep, closeCheckout, setCheckoutStep,
    cart, removeFromCart, clearCart, user, openAuth,
    lastOrder, setLastOrder, setView,
  } = useApp();

  const [cardName, setCardName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvc, setCvc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const total = Math.round(cart.reduce((s, i) => s + i.total, 0) * 100) / 100;
  const needsCard = total > 0;

  function close() {
    closeCheckout();
    setError(null);
    if (checkoutStep === "success") resetAll();
  }

  function resetAll() {
    setCardName("");
    setCardNumber("");
    setExpiry("");
    setCvc("");
    setLastOrder(null);
    clearCart();
    setCheckoutStep("cart");
  }

  function formatCardNumber(v: string): string {
    const digits = v.replace(/\D/g, "").slice(0, 16);
    return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
  }

  function formatExpiry(v: string): string {
    const digits = v.replace(/\D/g, "").slice(0, 4);
    if (digits.length <= 2) return digits;
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }

  async function pay() {
    setError(null);
    if (!user) {
      closeCheckout();
      openAuth("signin");
      toast.info("Please sign in to complete your order");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: cart.map((i) => ({
            kind: i.kind,
            planId: i.planId,
            tld: i.tld,
            domainName: i.domainName,
            termMonths: i.termMonths,
          })),
          // Free orders ($0) need no payment details at all
          card: needsCard ? { name: cardName, number: cardNumber, expiry, cvc } : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Payment failed");
        return;
      }
      setLastOrder(data as CheckoutResult);
      setCheckoutStep("success");
    } catch {
      setError("Network error — please try again");
    } finally {
      setBusy(false);
    }
  }

  const termLabel = (months: number) =>
    BILLING_TERMS.find((t) => t.months === months)?.label ?? `${months} months`;

  return (
    <Dialog
      open={checkoutOpen}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-lg border-white/10 bg-[#0d1220] max-h-[90vh] overflow-y-auto">
        {checkoutStep !== "success" && (
          <>
            <DialogHeader>
              <DialogTitle className="text-xl">
                {checkoutStep === "cart" ? "Your cart" : "Payment details"}
              </DialogTitle>
              <DialogDescription>
                {checkoutStep === "cart"
                  ? "Review your order before checkout."
                  : "Demo checkout — no real payment is processed."}
              </DialogDescription>
            </DialogHeader>

            {checkoutStep === "cart" && (
              <div>
                {cart.length === 0 ? (
                  <div className="py-10 text-center">
                    <p className="text-sm text-muted-foreground">Your cart is empty.</p>
                    <Button variant="outline" onClick={close} className="mt-4 border-white/15 hover:bg-white/5">
                      Browse plans
                    </Button>
                  </div>
                ) : (
                  <>
                    <ul className="space-y-2.5">
                      {cart.map((i) => (
                        <li key={i.key} className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium truncate">{i.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {i.kind === "hosting"
                                ? `${formatUSD(i.unitPrice)}/mo × ${termLabel(i.termMonths)}`
                                : "1 year registration"}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-sm font-semibold">{formatUSD(i.total)}</span>
                            <Button
                              variant="ghost" size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              onClick={() => removeFromCart(i.key)}
                              aria-label={`Remove ${i.name}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                    <Separator className="my-4 bg-white/10" />
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-muted-foreground">Total due today</span>
                      <span className="text-xl font-bold">{formatUSD(total)}</span>
                    </div>
                    <Button
                      onClick={() => {
                        if (!user) {
                          closeCheckout();
                          openAuth("signin");
                        } else if (needsCard) {
                          setCheckoutStep("payment");
                        } else {
                          pay(); // $0 order — skip the card step entirely
                        }
                      }}
                      className="mt-5 w-full h-11 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0"
                    >
                      {!user ? "Sign in to continue" : needsCard ? "Proceed to payment" : "Activate free plan"}
                      <ArrowRight className="ml-2 h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
            )}

            {checkoutStep === "payment" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  pay();
                }}
                className="space-y-4"
              >
                <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">{cart.length} item{cart.length > 1 ? "s" : ""}</span>
                  <span className="text-lg font-bold">{formatUSD(total)}</span>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cc-name">Cardholder name</Label>
                  <Input id="cc-name" required minLength={2} value={cardName}
                    onChange={(e) => setCardName(e.target.value)} placeholder="As printed on card"
                    className="border-white/10 bg-background/60" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cc-number">Card number</Label>
                  <div className="relative">
                    <CreditCard className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input id="cc-number" required inputMode="numeric" value={cardNumber}
                      onChange={(e) => setCardNumber(formatCardNumber(e.target.value))}
                      placeholder="4242 4242 4242 4242"
                      className="pl-9 border-white/10 bg-background/60 font-mono" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="cc-exp">Expiry (MM/YY)</Label>
                    <Input id="cc-exp" required inputMode="numeric" value={expiry}
                      onChange={(e) => setExpiry(formatExpiry(e.target.value))} placeholder="09/29"
                      className="border-white/10 bg-background/60 font-mono" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cc-cvc">CVC</Label>
                    <Input id="cc-cvc" required inputMode="numeric" value={cvc}
                      onChange={(e) => setCvc(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="123"
                      className="border-white/10 bg-background/60 font-mono" />
                  </div>
                </div>

                {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

                <Button type="submit" disabled={busy || cart.length === 0}
                  className="w-full h-11 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0">
                  {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Lock className="h-4 w-4 mr-2" />}
                  Pay {formatUSD(total)}
                </Button>
                <p className="text-center text-xs text-muted-foreground">
                  Secured with 256-bit encryption (demo gateway)
                </p>
              </form>
            )}
          </>
        )}

        {checkoutStep === "success" && lastOrder && (
          <div className="text-center py-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-violet-600 to-cyan-500 shadow-lg shadow-violet-600/30">
              <PartyPopper className="h-7 w-7 text-white" aria-hidden="true" />
            </div>
            <DialogTitle className="mt-4 text-2xl">Order confirmed!</DialogTitle>
            <DialogDescription className="mt-2">
              Your services are being provisioned and will appear in your dashboard within minutes.
            </DialogDescription>

            <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left space-y-2.5">
              <Row label="Order number" value={lastOrder.orderNumber} mono />
              <Row label="Invoice" value={lastOrder.invoiceNumber} mono />
              <Row label="Total paid" value={formatUSD(lastOrder.total)} strong />
            </div>

            <div className="mt-6 flex flex-col sm:flex-row gap-2 justify-center">
              <Button
                onClick={() => {
                  close();
                  setView("dashboard");
                }}
                className={cn(
                  "h-11 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500",
                  "hover:from-violet-500 hover:to-cyan-400 text-white border-0"
                )}
              >
                Go to dashboard
              </Button>
              <Button variant="outline" onClick={close} className="h-11 border-white/15 hover:bg-white/5">
                Done
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value, mono, strong }: { label: string; value: string; mono?: boolean; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn(mono && "font-mono", strong ? "text-base font-bold text-gradient" : "font-medium")}>
        {value}
      </span>
    </div>
  );
}
