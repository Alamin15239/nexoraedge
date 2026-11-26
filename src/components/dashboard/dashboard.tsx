"use client";

import { useEffect, useState } from "react";
import {
  LayoutDashboard, Server, Globe2, ReceiptText, UserRound,
  ArrowLeft, RefreshCw, Plus, CalendarClock, Wallet, LogOut, Rocket,
} from "lucide-react";
import { SitesPanel } from "@/components/dashboard/sites-panel";
import { toast } from "sonner";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { LogoButton } from "@/components/logo";
import { useApp } from "@/store/app";
import { formatUSD } from "@/lib/products";
import { cn } from "@/lib/utils";
import type { InvoiceItem, ServiceItem } from "@/lib/types";

type Tab = "overview" | "services" | "sites" | "invoices" | "profile";

const TABS: { id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "services", label: "My services", icon: Server },
  { id: "sites", label: "Deployments", icon: Rocket },
  { id: "invoices", label: "Invoices", icon: ReceiptText },
  { id: "profile", label: "Profile", icon: UserRound },
];

interface AccountUsage {
  plan: { active: boolean; id: string | null };
  sites: { used: number; limit: number | null; remaining: number | null };
  storage: { usedBytes: number; limitBytes: number | null; remainingBytes: number | null; measured: boolean; perSiteLimitBytes: number; maxFileBytes: number; maxFilesPerSite: number; scope: string };
  bandwidth: { measured: boolean; status: string; message: string };
  databases: { provisioned: boolean; status: string; message: string };
}

function formatUsageBytes(bytes: number | null): string {
  if (bytes === null) return "Not available";
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function statusBadge(status: string) {
  const map: Record<string, { label: string; className: string }> = {
    ACTIVE: { label: "Active", className: "bg-cyan-400/10 text-cyan-300 border-cyan-400/25" },
    PENDING: { label: "Pending", className: "bg-amber-400/10 text-amber-300 border-amber-400/25" },
    CANCELLED: { label: "Cancelled", className: "bg-rose-400/10 text-rose-300 border-rose-400/25" },
    PAID: { label: "Paid", className: "bg-cyan-400/10 text-cyan-300 border-cyan-400/25" },
    REFUNDED: { label: "Refunded", className: "bg-rose-400/10 text-rose-300 border-rose-400/25" },
  };
  const s = map[status] ?? { label: status, className: "bg-white/5 text-muted-foreground border-white/10" };
  return <Badge variant="outline" className={cn(s.className)}>{s.label}</Badge>;
}

export function Dashboard() {
  const { user, setView, scrollTo, setUser } = useApp();
  const [tab, setTab] = useState<Tab>(() => {
    // Deep-link: /#deploy (GitHub App install redirects here) opens the
    // deployment wizard directly instead of the overview.
    if (typeof window !== "undefined" && window.location.hash === "#deploy") return "sites";
    return "overview";
  });
  const [services, setServices] = useState<ServiceItem[] | null>(null);
  const [invoices, setInvoices] = useState<InvoiceItem[] | null>(null);
  const [usage, setUsage] = useState<AccountUsage | null>(null);

  // Every dashboard page has its own URL address (#sites, #deploy, #invoices…).
  // "#deploy" is preserved (the install redirect lands in the wizard itself).
  useEffect(() => {
    if (tab === "sites" && window.location.hash === "#deploy") return;
    history.replaceState(null, "", tab === "overview" ? "#" : `#${tab}`);
  }, [tab]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetch("/api/account/services").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      fetch("/api/account/invoices").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
    ])
      .then(([s, i]) => {
        if (!alive) return;
        setServices(s.services);
        setInvoices(i.invoices);
      })
      .catch(() => {
        if (alive) toast.error("Could not load your account data");
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    fetch("/api/account/usage")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((data: AccountUsage) => { if (alive) setUsage(data); })
      .catch(() => { if (alive) toast.error("Could not load hosting usage"); });
    return () => { alive = false; };
  }, []);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setView("home");
    toast.success("Signed out");
  }

  if (!user) return null;

  const activeServices = (services ?? []).filter((s) => s.status === "ACTIVE");
  const domainCount = activeServices.filter((s) => s.productType === "DOMAIN").length;
  const totalSpend = (invoices ?? []).reduce((sum, i) => sum + i.amount, 0);
  const nextRenewal = activeServices
    .map((s) => (s.renewsAt ? new Date(s.renewsAt) : null))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];

  const initials = user.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div className="flex min-h-screen">
      {/* Sidebar — desktop */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-white/[0.06] bg-[#0d1220]">
        <div className="px-5 h-16 flex items-center border-b border-white/[0.06]">
          <LogoButton />
        </div>
        <nav className="flex-1 p-3 space-y-1" aria-label="Dashboard navigation">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={cn(
                "w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors cursor-pointer",
                tab === t.id
                  ? "bg-gradient-to-r from-violet-600/20 to-cyan-500/10 text-foreground border border-violet-500/25"
                  : "text-muted-foreground hover:text-foreground hover:bg-white/5 border border-transparent"
              )}
            >
              <t.icon className="h-4 w-4" />
              {t.label}
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-white/[0.06] space-y-1">
          <button
            onClick={() => { setView("home"); scrollTo("hosting"); }}
            className="w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm text-muted-foreground hover:text-foreground hover:bg-white/5 cursor-pointer"
          >
            <Plus className="h-4 w-4" /> New order
          </button>
          <button
            onClick={logout}
            className="w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
          >
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 border-b border-white/[0.06] bg-[#0d1220]/60 backdrop-blur flex items-center justify-between px-4 sm:px-6 sticky top-0 z-40">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => setView("home")} className="md:hidden" aria-label="Back to site">
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div className="md:hidden"><LogoButton compact /></div>
            <h1 className="text-base font-semibold hidden sm:block">Client area</h1>
          </div>
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              onClick={() => { setView("home"); scrollTo("hosting"); }}
              className="bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 font-semibold"
            >
              <Plus className="h-4 w-4 mr-1.5" /> New order
            </Button>
            <Avatar className="h-8 w-8 border border-white/10">
              <AvatarFallback className="bg-gradient-to-br from-violet-600/80 to-cyan-600/80 text-white text-xs font-bold">
                {initials}
              </AvatarFallback>
            </Avatar>
          </div>
        </header>

        {/* Mobile tabs */}
        <div className="md:hidden flex gap-1 overflow-x-auto border-b border-white/[0.06] px-4 py-2 bg-[#0d1220]/60">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                "whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium cursor-pointer transition-colors",
                tab === t.id ? "bg-white/10 text-foreground" : "text-muted-foreground"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          {tab === "overview" && (
            <div className="space-y-6 max-w-5xl">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard icon={Server} label="Active services" value={services ? String(activeServices.length) : "—"} tint="text-violet-400 bg-violet-400/10" />
                <StatCard icon={Globe2} label="Domains" value={services ? String(domainCount) : "—"} tint="text-cyan-400 bg-cyan-400/10" />
                <StatCard icon={Wallet} label="Total spend" value={invoices ? formatUSD(totalSpend) : "—"} tint="text-violet-400 bg-violet-400/10" />
                <StatCard icon={CalendarClock} label="Next renewal" value={nextRenewal ? format(nextRenewal, "MMM d, yyyy") : "—"} tint="text-cyan-400 bg-cyan-400/10" />
              </div>

              <Card className="border-white/10 bg-[#101624]">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Hosting usage</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    {usage ? usage.plan.active ? `Active plan: ${usage.plan.id}` : "No active hosting plan" : "Loading resource usage…"}
                  </p>
                </CardHeader>
                <CardContent className="space-y-4">
                  {!usage ? (
                    <Skeleton className="h-16 w-full bg-white/5" />
                  ) : (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-muted-foreground">Websites</span>
                            <span className="font-medium tabular-nums">{usage.sites.used} / {usage.sites.limit ?? "—"}</span>
                          </div>
                          <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                            <div className="h-full rounded-full bg-violet-400" style={{ width: `${usage.sites.limit ? Math.min(100, usage.sites.used / usage.sites.limit * 100) : 0}%` }} />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-muted-foreground">NexoraEdge file storage</span>
                            <span className="font-medium tabular-nums">{formatUsageBytes(usage.storage.usedBytes)} / {formatUsageBytes(usage.storage.limitBytes)}</span>
                          </div>
                          <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                            <div className="h-full rounded-full bg-cyan-400" style={{ width: `${usage.storage.limitBytes ? Math.min(100, usage.storage.usedBytes / usage.storage.limitBytes * 100) : 0}%` }} />
                          </div>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Bandwidth: {usage.bandwidth.measured ? "Measured" : "Not measured"} · Managed databases: {usage.databases.provisioned ? "Available" : "Not provisioned"}
                      </p>
                      <p className="text-[11px] text-muted-foreground">{usage.storage.scope} Per-site limits: {formatUsageBytes(usage.storage.perSiteLimitBytes)}, {formatUsageBytes(usage.storage.maxFileBytes)} per file, {usage.storage.maxFilesPerSite} files maximum.</p>
                    </>
                  )}
                </CardContent>
              </Card>

              <Card className="border-white/10 bg-[#101624]">
                <CardHeader className="flex flex-row items-center justify-between pb-3">
                  <CardTitle className="text-base">Recent services</CardTitle>
                  <Button variant="ghost" size="sm" onClick={() => setTab("services")} className="text-violet-300 hover:text-violet-200 hover:bg-violet-500/10">
                    View all
                  </Button>
                </CardHeader>
                <CardContent>
                  {!services ? (
                    <div className="space-y-3">
                      <Skeleton className="h-12 w-full bg-white/5" />
                      <Skeleton className="h-12 w-full bg-white/5" />
                    </div>
                  ) : services.length === 0 ? (
                    <EmptyState
                      title="No services yet"
                      desc="Order a hosting plan or register a domain to get started."
                      action={() => { setView("home"); scrollTo("hosting"); }}
                    />
                  ) : (
                    <ul className="space-y-2.5">
                      {services.slice(0, 3).map((s) => (
                        <li key={s.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                          <div className="flex items-center gap-3 min-w-0">
                            {s.productType === "DOMAIN" ? (
                              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-400/10 shrink-0">
                                <Globe2 className="h-4 w-4 text-cyan-400" />
                              </span>
                            ) : (
                              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-400/10 shrink-0">
                                <Server className="h-4 w-4 text-violet-400" />
                              </span>
                            )}
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">{s.productName}</p>
                              <p className="text-xs text-muted-foreground">
                                {s.productType === "DOMAIN" ? "Domain registration" : "Web hosting"}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            {s.renewsAt && (
                              <span className="hidden sm:inline text-xs text-muted-foreground">
                                renews {format(new Date(s.renewsAt), "MMM d, yyyy")}
                              </span>
                            )}
                            {statusBadge(s.status)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {tab === "services" && (
            <Card className="border-white/10 bg-[#101624] max-w-5xl">
              <CardHeader className="flex flex-row items-center justify-between pb-4">
                <CardTitle className="text-base">My services</CardTitle>
                <Button variant="outline" size="sm" onClick={() => setView("home")} className="border-white/15 hover:bg-white/5">
                  <Plus className="h-4 w-4 mr-1.5" /> Add service
                </Button>
              </CardHeader>
              <CardContent>
                {!services ? (
                  <div className="space-y-3">
                    <Skeleton className="h-12 w-full bg-white/5" />
                    <Skeleton className="h-12 w-full bg-white/5" />
                    <Skeleton className="h-12 w-full bg-white/5" />
                  </div>
                ) : services.length === 0 ? (
                  <EmptyState
                    title="Nothing here yet"
                    desc="Your hosting plans and domains will show up here after checkout."
                    action={() => { setView("home"); scrollTo("hosting"); }}
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="border-white/[0.06]">
                          <TableHead>Product</TableHead>
                          <TableHead className="hidden sm:table-cell">Type</TableHead>
                          <TableHead className="hidden md:table-cell">Term</TableHead>
                          <TableHead>Price</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="hidden sm:table-cell">Renews</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {services.map((s) => (
                          <TableRow key={s.id} className="border-white/[0.06]">
                            <TableCell className="font-medium max-w-52 truncate">{s.productName}</TableCell>
                            <TableCell className="hidden sm:table-cell text-muted-foreground">
                              {s.productType === "DOMAIN" ? "Domain" : "Hosting"}
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-muted-foreground">{s.termMonths} mo</TableCell>
                            <TableCell>{formatUSD(s.price)}</TableCell>
                            <TableCell>{statusBadge(s.status)}</TableCell>
                            <TableCell className="hidden sm:table-cell text-muted-foreground">
                              {s.renewsAt ? format(new Date(s.renewsAt), "MMM d, yyyy") : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {tab === "sites" && <SitesPanel />}

          {tab === "invoices" && (
            <Card className="border-white/10 bg-[#101624] max-w-5xl">
              <CardHeader className="pb-4">
                <CardTitle className="text-base">Invoices</CardTitle>
              </CardHeader>
              <CardContent>
                {!invoices ? (
                  <div className="space-y-3">
                    <Skeleton className="h-12 w-full bg-white/5" />
                    <Skeleton className="h-12 w-full bg-white/5" />
                  </div>
                ) : invoices.length === 0 ? (
                  <EmptyState title="No invoices" desc="Invoices appear here after your first order." />
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="border-white/[0.06]">
                          <TableHead>Invoice</TableHead>
                          <TableHead className="hidden sm:table-cell">Order</TableHead>
                          <TableHead className="hidden md:table-cell">Date</TableHead>
                          <TableHead>Amount</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {invoices.map((i) => (
                          <TableRow key={i.id} className="border-white/[0.06]">
                            <TableCell className="font-mono text-sm">{i.number}</TableCell>
                            <TableCell className="hidden sm:table-cell font-mono text-sm text-muted-foreground">{i.orderNumber ?? "—"}</TableCell>
                            <TableCell className="hidden md:table-cell text-muted-foreground">{format(new Date(i.createdAt), "MMM d, yyyy")}</TableCell>
                            <TableCell className="font-semibold">{formatUSD(i.amount)}</TableCell>
                            <TableCell>{statusBadge(i.status)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {tab === "profile" && (
            <Card className="border-white/10 bg-[#101624] max-w-xl">
              <CardHeader className="pb-4">
                <CardTitle className="text-base">Profile</CardTitle>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="flex items-center gap-4">
                  <Avatar className="h-14 w-14 border border-white/10">
                    <AvatarFallback className="bg-gradient-to-br from-violet-600/80 to-cyan-600/80 text-white font-bold">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <p className="font-semibold">{user.name}</p>
                    <p className="text-sm text-muted-foreground">{user.email}</p>
                    <Badge variant="outline" className="mt-1.5 bg-violet-500/10 text-violet-300 border-violet-500/25">
                      {user.role === "ADMIN" ? "Administrator" : "Customer"}
                    </Badge>
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-sm text-muted-foreground space-y-2">
                  <p className="flex items-center gap-2 font-medium text-foreground">
                    <RefreshCw className="h-4 w-4 text-cyan-400" /> Account details
                  </p>
                  <p>Member since {format(new Date(user.createdAt), "MMMM yyyy")}</p>
                  <p>Session secured with signed HTTP-only cookies · passwords hashed with scrypt</p>
                </div>
                <Button
                  variant="outline"
                  onClick={logout}
                  className="w-40 border-white/15 hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30"
                >
                  <LogOut className="h-4 w-4 mr-2" /> Sign out
                </Button>
              </CardContent>
            </Card>
          )}
        </main>
      </div>
    </div>
  );
}

function StatCard({
  icon: Icon, label, value, tint,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  tint: string;
}) {
  return (
    <div className="glass-card rounded-2xl p-5">
      <div className="flex items-center justify-between">
        <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${tint}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-3 text-2xl font-bold tracking-tight">{value}</p>
      <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
    </div>
  );
}

function EmptyState({ title, desc, action }: { title: string; desc: string; action?: () => void }) {
  return (
    <div className="py-12 text-center">
      <p className="font-medium">{title}</p>
      <p className="mt-1.5 text-sm text-muted-foreground max-w-sm mx-auto">{desc}</p>
      {action && (
        <Button
          onClick={action}
          className="mt-5 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 font-semibold"
        >
          Browse hosting plans
        </Button>
      )}
    </div>
  );
}
