"use client";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";

const QUOTES = [
  {
    name: "Amira Al-Rashid",
    role: "Founder, Atelier Studio",
    initials: "AA",
    quote:
      "We migrated 14 client sites to NexoraEdge in a weekend. Load times dropped 60% and the staging workflow is now part of how we ship.",
  },
  {
    name: "Diego Fernandez",
    role: "Indie developer",
    initials: "DF",
    quote:
      "The dashboard is what cPanel wishes it was. I registered a .ai domain, pointed it to my app and deployed — all before my coffee got cold.",
  },
  {
    name: "Lena Kowalski",
    role: "CTO, Baltic Notes",
    initials: "LK",
    quote:
      "Support answered at 2am on a Sunday and fixed a DNS misconfiguration in minutes. That alone justifies the plan price.",
  },
];

export function Testimonials() {
  return (
    <section className="border-y border-white/[0.06] bg-white/[0.015] py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Loved by builders <span className="text-gradient">worldwide</span>
          </h2>
        </div>
        <div className="mt-12 grid gap-5 lg:grid-cols-3">
          {QUOTES.map((q) => (
            <figure key={q.name} className="glass-card rounded-2xl p-6 flex flex-col">
              <blockquote className="text-sm leading-relaxed text-foreground/90 flex-1">
                &ldquo;{q.quote}&rdquo;
              </blockquote>
              <figcaption className="mt-5 flex items-center gap-3">
                <Avatar className="h-10 w-10 border border-white/10">
                  <AvatarFallback className="bg-gradient-to-br from-violet-600/70 to-cyan-600/70 text-white text-xs font-bold">
                    {q.initials}
                  </AvatarFallback>
                </Avatar>
                <div>
                  <p className="text-sm font-medium">{q.name}</p>
                  <p className="text-xs text-muted-foreground">{q.role}</p>
                </div>
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}
