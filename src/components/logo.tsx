"use client";

import { useApp } from "@/store/app";
import { cn } from "@/lib/utils";

export function LogoMark({ size = 34, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="nexora-grad" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#8B5CF6" />
          <stop offset="1" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="42" height="42" rx="12" fill="url(#nexora-grad)" />
      <path
        d="M15 34V14l18 20V14"
        stroke="#0B0F1A"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5 select-none">
      <LogoMark />
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="text-[17px] font-bold tracking-tight text-foreground">
            Nexora<span className="text-gradient">Edge</span>
          </span>
          <span className="text-[10px] font-medium text-muted-foreground tracking-wide">.digital</span>
        </span>
      )}
    </span>
  );
}

export function LogoButton({ compact = false, className }: { compact?: boolean; className?: string }) {
  const setView = useApp((s) => s.setView);
  return (
    <button
      onClick={() => setView("home")}
      className={cn("cursor-pointer transition-opacity hover:opacity-80", className)}
      aria-label="NexoraEdge home"
    >
      <Logo compact={compact} />
    </button>
  );
}
