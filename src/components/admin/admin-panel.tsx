"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { format } from "date-fns";
import {
  ArrowLeft, DollarSign, ShoppingCart, Users, Globe2,
  ShieldAlert, RefreshCw,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { LogoButton } from "@/components/logo";
import { useApp } from "@/store/app";
import { formatUSD } from "@/lib/products";
import type { AdminStats } from "@/lib/types";
import { HostingOperations } from "@/components/admin/hosting-operations";

export function AdminPanel() {
  const { user, setView } = useApp();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user || user.role !== "ADMIN") return;
    let alive = true;
    fetch("/api/admin/stats")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((data) => {
        if (alive) setStats(data);
      })
      .catch(() => {
        if (alive) toast.error("Could not load admin statistics");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [user]);

  if (!user) return null;

  if (user.role !== "ADMIN") {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="glass-card rounded-2xl p-8 text-center max-w-md">
          <ShieldAlert className="h-10 w-10 mx-auto text-rose-400" aria-hidden="true" />
          <h1 className="mt-4 text-xl font-bold">Access denied</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            The admin panel is restricted to NexoraEdge administrators.
          </p>
          <Button onClick={() => setView("home")} className="mt-6 border-white/15 hover:bg-white/5" variant="outline">
            Back to site
          </Button>
        </div>
      </div>
    );
  }

  const initials = user.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div className="flex min-h-screen flex-col">
      <header className="h-16 border-b border-white/[0.06] bg-[#0d1220]/60 backdrop-blur flex items-center justify-between px-4 sm:px-6 sticky top-0 z-40">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => setView("home")} aria-label="Back to site">
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <LogoButton />
          <span className="text-sm font-medium text-gradient hidden sm:inline">Admin panel</span>
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setStats(null);
              setLoading(true);
              fetch("/api/admin/stats")
                .then((r) => r.json())
                .then((d) => setStats(d))
                .catch(() => toast.error("Refresh failed"))
                .finally(() => setLoading(false));
            }}
            className="border-white/15 hover:bg-white/5"
          >
            <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
          </Button>
          <Avatar className="h-8 w-8 border border-white/10">
            <AvatarFallback className="bg-gradient-to-br from-violet-600/80 to-cyan-600/80 text-white text-xs font-bold">
              {initials}
            </AvatarFallback>
          </Avatar>
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 lg:p-8 space-y-6">
        <div className="max-w-6xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Business overview</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Revenue, customers and orders across the whole platform.
            </p>
          </div>

          <HostingOperations />

          {!loading && stats && (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <AdminStat icon={DollarSign} label="Total revenue" value={formatUSD(stats.revenue)} tint="text-violet-400 bg-violet-400/10" />
                <AdminStat icon={ShoppingCart} label="Orders" value={String(stats.orders)} tint="text-cyan-400 bg-cyan-400/10" />
                <AdminStat icon={Users} label="Customers" value={String(stats.customers)} tint="text-violet-400 bg-violet-400/10" />
                <AdminStat icon={Globe2} label="Active domains" value={String(stats.activeDomains)} tint="text-cyan-400 bg-cyan-400/10" />
              </div>

              <Card className="border-white/10 bg-[#101624]">
                <CardHeader className="pb-4">
                  <CardTitle className="text-base">Revenue — last 6 months</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={stats.monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="revenue-grad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#8B5CF6" />
                            <stop offset="100%" stopColor="#22D3EE" stopOpacity={0.65} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                        <XAxis dataKey="month" stroke="#8a94a8" fontSize={12} tickLine={false} axisLine={false} />
                        <YAxis
                          stroke="#8a94a8" fontSize={12} tickLine={false} axisLine={false}
                          tickFormatter={(v: number) => `$${v}`}
                          width={52}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(139,92,246,0.08)" }}
                          contentStyle={{
                            background: "#101624",
                            border: "1px solid rgba(255,255,255,0.1)",
                            borderRadius: 12,
                            color: "#e7ebf3",
                            fontSize: 13,
                          }}
                          formatter={(value: number | string, name: string) =>
                            name === "revenue" ? [formatUSD(Number(value)), "Revenue"] : [value, name]
                          }
                        />
                        <Bar dataKey="revenue" fill="url(#revenue-grad)" radius={[6, 6, 0, 0]} maxBarSize={48} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-white/10 bg-[#101624]">
                <CardHeader className="pb-4">
                  <CardTitle className="text-base">Recent orders</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="border-white/[0.06]">
                          <TableHead>Order</TableHead>
                          <TableHead>Customer</TableHead>
                          <TableHead className="hidden md:table-cell">Items</TableHead>
                          <TableHead className="hidden sm:table-cell">Date</TableHead>
                          <TableHead>Total</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {stats.recentOrders.map((o) => (
                          <TableRow key={o.id} className="border-white/[0.06]">
                            <TableCell className="font-mono text-sm">{o.orderNumber}</TableCell>
                            <TableCell>
                              <p className="text-sm font-medium">{o.customerName}</p>
                              <p className="text-xs text-muted-foreground">{o.customerEmail}</p>
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-muted-foreground">{o.itemCount}</TableCell>
                            <TableCell className="hidden sm:table-cell text-muted-foreground">
                              {format(new Date(o.createdAt), "MMM d, yyyy")}
                            </TableCell>
                            <TableCell className="font-semibold">{formatUSD(o.total)}</TableCell>
                            <TableCell>
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-400/10 border border-cyan-400/25 px-2.5 py-0.5 text-xs text-cyan-300">
                                {o.status}
                              </span>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-white/10 bg-[#101624]">
                <CardHeader className="pb-4">
                  <CardTitle className="text-base">Customers</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto max-h-96 overflow-y-auto rounded-lg">
                    <Table>
                      <TableHeader className="sticky top-0 bg-[#101624] z-10">
                        <TableRow className="border-white/[0.06]">
                          <TableHead>Customer</TableHead>
                          <TableHead className="hidden sm:table-cell">Joined</TableHead>
                          <TableHead>Orders</TableHead>
                          <TableHead>Spend</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {(stats.customerList ?? []).map((c) => (
                          <TableRow key={c.id} className="border-white/[0.06]">
                            <TableCell>
                              <div className="flex items-center gap-3">
                                <Avatar className="h-7 w-7 border border-white/10">
                                  <AvatarFallback className="bg-white/10 text-[10px] font-bold text-foreground">
                                    {c.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
                                  </AvatarFallback>
                                </Avatar>
                                <div>
                                  <p className="text-sm font-medium">{c.name}</p>
                                  <p className="text-xs text-muted-foreground">{c.email}</p>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="hidden sm:table-cell text-muted-foreground">
                              {format(new Date(c.createdAt), "MMM d, yyyy")}
                            </TableCell>
                            <TableCell className="text-muted-foreground">{c.orders}</TableCell>
                            <TableCell className="font-semibold">{formatUSD(c.spend)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </>
          )}

          {loading && (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-28 rounded-2xl bg-white/5" />
                ))}
              </div>
              <Skeleton className="h-72 rounded-2xl bg-white/5" />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function AdminStat({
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
