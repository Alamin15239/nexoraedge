"use client";

import { LogoButton } from "@/components/logo";

const COLUMNS = [
  {
    title: "Products",
    links: ["Web hosting", "Domains", "Edge CDN", "SSL certificates"],
  },
  {
    title: "Company",
    links: ["About us", "Careers", "Blog", "Status"],
  },
  {
    title: "Support",
    links: ["Help center", "Contact us", "System status", "Report abuse"],
  },
];

export function Footer() {
  return (
    <footer className="mt-auto border-t border-white/[0.06] bg-white/[0.015]">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid gap-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div>
            <LogoButton />
            <p className="mt-4 max-w-xs text-sm text-muted-foreground leading-relaxed">
              Fast, fair hosting from the edge. Built for developers, creators and
              businesses that need speed without complexity.
            </p>
            <p className="mt-4 text-xs text-muted-foreground">nexoraedge.digital</p>
          </div>
          {COLUMNS.map((c) => (
            <nav key={c.title} aria-label={c.title}>
              <h3 className="text-sm font-semibold">{c.title}</h3>
              <ul className="mt-4 space-y-2.5">
                {c.links.map((l) => (
                  <li key={l}>
                    <span className="text-sm text-muted-foreground hover:text-foreground cursor-pointer transition-colors">
                      {l}
                    </span>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="mt-10 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-white/[0.06] pt-6">
          <p className="text-xs text-muted-foreground">
            © {new Date().getFullYear()} NexoraEdge Digital. All rights reserved.
          </p>
          <p className="text-xs text-muted-foreground">
            Prices in USD · Demo payments only — no real cards are charged
          </p>
        </div>
      </div>
    </footer>
  );
}
