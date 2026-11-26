"use client";

import { useState } from "react";
import { ShoppingBag, Menu, LayoutDashboard, ShieldCheck, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { LogoButton } from "@/components/logo";
import { useApp } from "@/store/app";
import { cn } from "@/lib/utils";

const LINKS = [
  { id: "hosting", label: "Hosting" },
  { id: "domains", label: "Roadmap" },
  { id: "features", label: "Features" },
  { id: "faq", label: "FAQ" },
];

export function Navbar() {
  const { user, cart, openAuth, openCheckout, setView, scrollTo } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);

  function goSection(id: string) {
    setMobileOpen(false);
    scrollTo(id);
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    useApp.getState().setUser(null);
    setView("home");
    toast.success("Signed out");
  }

  const initials = user
    ? user.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase()
    : "";

  return (
    <header className="fixed top-0 inset-x-0 z-50 border-b border-white/[0.06] bg-[#0b0f1a]/85 backdrop-blur-xl">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex h-16 items-center justify-between gap-4">
          <LogoButton />

          <nav className="hidden md:flex items-center gap-1" aria-label="Main navigation">
            {LINKS.map((l) => (
              <button
                key={l.id}
                onClick={() => goSection(l.id)}
                className="rounded-lg px-3.5 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-white/5 transition-colors cursor-pointer"
              >
                {l.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={openCheckout}
              className="relative text-muted-foreground hover:text-foreground"
              aria-label={`Cart, ${cart.length} items`}
            >
              <ShoppingBag className="h-5 w-5" />
              {cart.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-gradient-to-r from-violet-600 to-cyan-500 text-[10px] font-bold text-white px-1">
                  {cart.length}
                </span>
              )}
            </Button>

            {user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer" aria-label="Account menu">
                    <Avatar className="h-9 w-9 border border-white/10">
                      <AvatarFallback className="bg-gradient-to-br from-violet-600/80 to-cyan-600/80 text-white text-xs font-bold">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52 border-white/10">
                  <DropdownMenuLabel>
                    <p className="text-sm font-medium">{user.name}</p>
                    <p className="text-xs text-muted-foreground font-normal truncate">{user.email}</p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setView("dashboard")} className="cursor-pointer">
                    <LayoutDashboard className="h-4 w-4 mr-2" /> My dashboard
                  </DropdownMenuItem>
                  {user.role === "ADMIN" && (
                    <DropdownMenuItem onClick={() => setView("admin")} className="cursor-pointer">
                      <ShieldCheck className="h-4 w-4 mr-2" /> Admin panel
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout} className="cursor-pointer text-destructive focus:text-destructive">
                    <LogOut className="h-4 w-4 mr-2" /> Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <>
                <Button variant="ghost" onClick={() => openAuth("signin")} className="text-muted-foreground hover:text-foreground">
                  Sign in
                </Button>
                <Button
                  onClick={() => openAuth("signup")}
                  className="hidden sm:inline-flex font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0"
                >
                  Get started
                </Button>
              </>
            )}

            <Button
              variant="ghost"
              size="icon"
              className="md:hidden text-muted-foreground"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle menu"
              aria-expanded={mobileOpen}
            >
              <Menu className="h-5 w-5" />
            </Button>
          </div>
        </div>
      </div>

      {mobileOpen && (
        <nav className="md:hidden border-t border-white/[0.06] bg-[#0b0f1a]/95 px-4 py-3 flex flex-col gap-1" aria-label="Mobile navigation">
          {LINKS.map((l) => (
            <button
              key={l.id}
              onClick={() => goSection(l.id)}
              className={cn(
                "rounded-lg px-3 py-2.5 text-left text-sm text-muted-foreground",
                "hover:text-foreground hover:bg-white/5 transition-colors cursor-pointer"
              )}
            >
              {l.label}
            </button>
          ))}
          {!user && (
            <Button
              onClick={() => { setMobileOpen(false); openAuth("signup"); }}
              className="mt-2 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 text-white border-0"
            >
              Get started
            </Button>
          )}
        </nav>
      )}
    </header>
  );
}
