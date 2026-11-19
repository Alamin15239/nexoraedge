"use client";

import { DomainSearch } from "./domain-search";
import { ArrowLeftRight, RefreshCw, ShieldCheck } from "lucide-react";
import { TLDS, formatUSD } from "@/lib/products";

export function DomainsSection() {
  return (
    <section id="domains" className="scroll-mt-24 border-y border-white/[0.06] bg-white/[0.015] py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Claim your name on the <span className="text-gradient">internet</span>
          </h2>
          <p className="mt-4 text-muted-foreground text-lg">
            Search availability across 12 extensions. Every domain comes with free WHOIS
            privacy and DNS management.
          </p>
        </div>

        <div className="mt-10 max-w-3xl mx-auto">
          <DomainSearch compact />
        </div>

        <div className="mt-12 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {TLDS.map((t) => (
            <div key={t.tld} className="glass-card rounded-xl p-4 text-center transition-transform hover:-translate-y-0.5">
              <p className="text-lg font-bold text-gradient">{t.tld}</p>
              <p className="mt-1 text-sm font-semibold">{formatUSD(t.price)}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">{t.note ?? "per year"}</p>
            </div>
          ))}
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-3 max-w-4xl mx-auto">
          <div className="flex items-start gap-3">
            <ArrowLeftRight className="h-5 w-5 mt-0.5 text-violet-400 shrink-0" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium">Free transfers</p>
              <p className="text-xs text-muted-foreground">Move domains in with zero transfer fees.</p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 mt-0.5 text-cyan-400 shrink-0" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium">WHOIS privacy</p>
              <p className="text-xs text-muted-foreground">Your contact details stay private, always.</p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <RefreshCw className="h-5 w-5 mt-0.5 text-violet-400 shrink-0" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium">Auto-renewal</p>
              <p className="text-xs text-muted-foreground">Never lose a domain to expiration again.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
