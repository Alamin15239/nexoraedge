"use client";

import { Globe2, Zap, Headset } from "lucide-react";

export function Hero() {
  return (
    <section className="relative overflow-hidden">
      <div className="hero-backdrop absolute inset-0" aria-hidden="true" />
      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-32 pb-16 sm:pt-40 sm:pb-24">
        <div className="mx-auto max-w-3xl text-center">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-violet-500/30 bg-violet-500/10 px-3.5 py-1.5 text-xs font-medium text-violet-300">
            <span className="flex h-1.5 w-1.5 rounded-full bg-gradient-to-r from-violet-400 to-cyan-400 animate-pulse" aria-hidden="true" />
            NexoraEdge development preview
          </div>

          <h1 className="text-4xl font-extrabold tracking-tight sm:text-6xl leading-[1.08]">
            Git-connected static hosting{" "}
            <span className="text-gradient">with clear limits</span>
          </h1>

          <p className="mt-6 text-lg text-muted-foreground sm:text-xl leading-relaxed max-w-2xl mx-auto">
            Publish supported static websites from GitHub, review deployment status and track your current storage usage. NexoraEdge is still in development; paid hosting, domain registration and server-side runtimes are not available yet.
          </p>

          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <a href="#hosting" className="rounded-xl bg-gradient-to-r from-violet-600 to-cyan-500 px-6 py-3 text-sm font-semibold text-white">Explore the free preview</a>
            <a href="#features" className="rounded-xl border border-white/15 px-6 py-3 text-sm font-semibold text-foreground hover:bg-white/5">See current capabilities</a>
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-x-8 gap-y-3 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-2">
              <Zap className="h-4 w-4 text-cyan-400" aria-hidden="true" /> GitHub-connected deploys
            </span>
            <span className="inline-flex items-center gap-2">
              <Globe2 className="h-4 w-4 text-violet-400" aria-hidden="true" /> Static site delivery
            </span>
            <span className="inline-flex items-center gap-2">
              <Headset className="h-4 w-4 text-cyan-400" aria-hidden="true" /> Usage visibility
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
