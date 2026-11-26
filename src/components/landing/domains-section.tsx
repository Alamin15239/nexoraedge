"use client";

import { Globe2, ShieldCheck, RefreshCw } from "lucide-react";

const ROADMAP = [
  {
    icon: Globe2,
    title: "Domain registration",
    description: "Live registrar search, registration and transfer workflows are not connected yet.",
  },
  {
    icon: ShieldCheck,
    title: "DNS and domain security",
    description: "DNS hosting, WHOIS privacy and domain verification workflows are planned.",
  },
  {
    icon: RefreshCw,
    title: "Renewals and billing",
    description: "Automatic renewals and domain billing will be added after registrar and payment integrations are ready.",
  },
];

export function DomainsSection() {
  return (
    <section id="domains" className="scroll-mt-24 border-y border-white/[0.06] bg-white/[0.015] py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Domain services are <span className="text-gradient">on the roadmap</span>
          </h2>
          <p className="mt-4 text-muted-foreground text-lg">
            NexoraEdge is not connected to a live domain registrar. Domain availability, prices, registration, transfers and DNS management are not currently offered.
          </p>
        </div>
        <div className="mt-12 grid gap-5 sm:grid-cols-3">
          {ROADMAP.map((item) => (
            <div key={item.title} className="glass-card rounded-2xl p-6">
              <item.icon className="h-6 w-6 text-violet-300" aria-hidden="true" />
              <h3 className="mt-4 text-base font-semibold">{item.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{item.description}</p>
              <p className="mt-4 text-xs font-medium uppercase tracking-wide text-amber-300">Planned</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
