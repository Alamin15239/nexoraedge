"use client";

import { Zap, ShieldCheck, Globe2, DatabaseBackup, Headset, Server } from "lucide-react";

const FEATURES = [
  {
    icon: Zap,
    title: "Git-connected publishing",
    desc: "Connect a GitHub repository and publish supported static website output through the NexoraEdge deployment pipeline.",
    tint: "text-cyan-400 bg-cyan-400/10",
  },
  {
    icon: ShieldCheck,
    title: "Deployment safeguards",
    desc: "Repository ownership checks, path validation, deployment state checks and account-scoped quotas help protect publishing operations.",
    tint: "text-violet-400 bg-violet-400/10",
  },
  {
    icon: Globe2,
    title: "Static site delivery",
    desc: "Published static files are served through NexoraEdge. Current preview storage is limited to 6 MB per website.",
    tint: "text-cyan-400 bg-cyan-400/10",
  },
  {
    icon: DatabaseBackup,
    title: "Deployment history",
    desc: "Review deployment status and logs. Automated customer backups and one-click restore are not available yet.",
    tint: "text-violet-400 bg-violet-400/10",
  },
  {
    icon: Headset,
    title: "Account dashboard",
    desc: "View your services, deployment records and measured static-file storage usage in one place.",
    tint: "text-cyan-400 bg-cyan-400/10",
  },
  {
    icon: Server,
    title: "Static-first platform",
    desc: "Static output is supported today. Server-side application hosting, managed databases and email hosting are not available yet.",
    tint: "text-violet-400 bg-violet-400/10",
  },
];

export function Features() {
  return (
    <section id="features" className="scroll-mt-24 py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            A clear foundation, <span className="text-gradient">built in stages</span>
          </h2>
          <p className="mt-4 text-muted-foreground text-lg">
            NexoraEdge is in development. The features below describe the current static-hosting preview, not a full commercial hosting service.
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
