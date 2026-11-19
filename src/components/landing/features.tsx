"use client";

import { Zap, ShieldCheck, Globe2, DatabaseBackup, Headset, Server } from "lucide-react";

const FEATURES = [
  {
    icon: Zap,
    title: "LiteSpeed & NVMe",
    desc: "Servers built on LiteSpeed web tech with enterprise NVMe arrays — up to 20x faster page loads than legacy hosts.",
    tint: "text-cyan-400 bg-cyan-400/10",
  },
  {
    icon: ShieldCheck,
    title: "Free SSL forever",
    desc: "Automatic Let's Encrypt certificates on every domain, renewed in the background. Zero config required.",
    tint: "text-violet-400 bg-violet-400/10",
  },
  {
    icon: Globe2,
    title: "Global edge CDN",
    desc: "Static assets cached across 7 regions. Visitors in Riyadh, Berlin or Tokyo all get the same instant load times.",
    tint: "text-cyan-400 bg-cyan-400/10",
  },
  {
    icon: DatabaseBackup,
    title: "Automatic backups",
    desc: "Daily snapshots kept for 30 days with one-click restore. Business plans add staging environments.",
    tint: "text-violet-400 bg-violet-400/10",
  },
  {
    icon: Headset,
    title: "24/7 human support",
    desc: "Real hosting engineers on chat around the clock — average first response under 3 minutes.",
    tint: "text-cyan-400 bg-cyan-400/10",
  },
  {
    icon: Server,
    title: "One-click deploys",
    desc: "WordPress, Laravel, Node.js or static — deploy from Git in one click with instant rollbacks.",
    tint: "text-violet-400 bg-violet-400/10",
  },
];

export function Features() {
  return (
    <section id="features" className="scroll-mt-24 py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Everything included, <span className="text-gradient">nothing to install</span>
          </h2>
          <p className="mt-4 text-muted-foreground text-lg">
            The platform handles performance, security and uptime so you can focus on shipping.
          </p>
        </div>

        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="glass-card rounded-2xl p-6 transition-colors hover:bg-white/[0.06]">
              <div className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${f.tint}`}>
                <f.icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-base font-semibold">{f.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
