"use client";

import { Button } from "@/components/ui/button";
import { ArrowRight } from "lucide-react";
import { useApp } from "@/store/app";

export function CtaBand() {
  const scrollTo = useApp((s) => s.scrollTo);
  return (
    <section className="py-16 sm:py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-violet-600/25 via-[#121828] to-cyan-500/20 px-6 py-14 text-center sm:px-16">
          <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                "radial-gradient(ellipse 60% 50% at 50% 0%, rgba(139,92,246,0.35), transparent), radial-gradient(ellipse 40% 40% at 90% 80%, rgba(34,211,238,0.25), transparent)",
            }}
            aria-hidden="true"
          />
          <div className="relative">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
              Try the current <span className="text-gradient">development preview</span>
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-muted-foreground">
              Explore GitHub-connected static publishing, deployment history and measured usage. Paid checkout and domain registration are not available yet.
            </p>
            <Button
              size="lg"
              onClick={() => scrollTo("hosting")}
              className="mt-8 h-12 px-8 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 shadow-xl shadow-violet-600/25"
            >
              Explore free preview <ArrowRight className="ml-2 h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
