"use client";

import { useEffect } from "react";
import { useApp } from "@/store/app";
import { Landing } from "@/components/landing/landing";
import { Dashboard } from "@/components/dashboard/dashboard";
import { AdminPanel } from "@/components/admin/admin-panel";
import { AuthDialog } from "@/components/auth-dialog";
import { CheckoutDialog } from "@/components/checkout-dialog";
import type { SafeUser } from "@/lib/types";

export default function Home() {
  const { view, authLoading, setUser, pendingScroll, clearPendingScroll } = useApp();

  // Keep the visible app section aligned with a real, refreshable URL.
  useEffect(() => {
    const syncRoute = () => {
      const path = window.location.pathname.replace(/\/+$/, "") || "/";
      const nextView = path === "/dashboard" ? "dashboard" : path === "/admin" ? "admin" : "home";
      useApp.getState().setView(nextView);
    };
    syncRoute();
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  // Restore session on first load
  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((data) => setUser((data.user as SafeUser) ?? null))
      .catch(() => setUser(null))
      .finally(() => useApp.getState().setAuthLoading(false));
  }, [setUser]);

  // Smooth-scroll to landing sections when requested
  useEffect(() => {
    if (!pendingScroll || view !== "home") return;
    const t = setTimeout(() => {
      document.getElementById(pendingScroll)?.scrollIntoView({ behavior: "smooth" });
      clearPendingScroll();
    }, 80);
    return () => clearTimeout(t);
  }, [pendingScroll, view, clearPendingScroll]);

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0b0f1a]">
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 rounded-full border-2 border-violet-500/30 border-t-violet-500 animate-spin" aria-label="Loading" />
          <p className="text-sm text-muted-foreground">Loading NexoraEdge…</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {view === "dashboard" && <Dashboard />}
      {view === "admin" && <AdminPanel />}
      {view === "home" && <Landing />}
      <AuthDialog />
      <CheckoutDialog />
    </>
  );
}
