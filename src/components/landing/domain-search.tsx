"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Search, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useApp } from "@/store/app";
import { formatUSD } from "@/lib/products";
import type { DomainResult } from "@/lib/types";
import { cn } from "@/lib/utils";

export function DomainSearch({ id, compact = false }: { id?: string; compact?: boolean }) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<DomainResult[] | null>(null);
  const [searchedName, setSearchedName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const addToCart = useApp((s) => s.addToCart);
  const openAuth = useApp((s) => s.openAuth);
  const user = useApp((s) => s.user);

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    const q = query.trim();
    if (q.length < 2) {
      setError("Enter at least 2 characters");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/domains/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Search failed");
        setResults(null);
        return;
      }
      setResults(data.results);
      setSearchedName(data.name);
    } catch {
      setError("Network error — please try again");
    } finally {
      setLoading(false);
    }
  }

  function addDomain(r: DomainResult) {
    if (!user) {
      openAuth("signup");
      toast.info("Create an account to register domains");
      return;
    }
    addToCart({
      key: `domain:${r.domain}`,
      kind: "domain",
      name: r.domain,
      tld: r.tld,
      domainName: r.domain,
      termMonths: 12,
      unitPrice: r.price,
      total: r.price,
    });
    toast.success(`${r.domain} added to cart`, { description: formatUSD(r.price) });
  }

  const visible = results ? results.slice(0, compact ? 6 : 8) : null;

  return (
    <div id={id} className="w-full">
      <form onSubmit={search} className="flex gap-2" role="search" aria-label="Domain search">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            placeholder="Find your perfect domain… e.g. nexoraedge"
            className="h-12 pl-10 pr-4 bg-background/60 border-white/10 text-[15px]"
            aria-label="Domain name"
          />
        </div>
        <Button
          type="submit"
          disabled={loading}
          className="h-12 px-6 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Search"}
        </Button>
      </form>

      {error && (
        <p className="mt-2 text-sm text-destructive" role="alert">{error}</p>
      )}

      {visible && (
        <div className="mt-5 glass-card rounded-2xl p-4 sm:p-5" aria-live="polite">
          <p className="text-sm text-muted-foreground mb-3">
            Availability for <span className="text-foreground font-medium">{searchedName}</span>:
          </p>
          <div className="grid sm:grid-cols-2 gap-2">
            {visible.map((r) => (
              <div
                key={r.domain}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors",
                  r.available
                    ? "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]"
                    : "border-white/5 bg-white/[0.01] opacity-55"
                )}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">
                    <span className="text-foreground">{r.domain.slice(0, r.domain.length - r.tld.length)}</span>
                    <span className="text-gradient font-semibold">{r.tld}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.status === "unknown"
                      ? "Could not verify right now"
                      : r.available
                        ? r.premium
                          ? "Premium domain"
                          : "1 year registration"
                        : "Already registered"}
                  </p>
                </div>
                {r.status === "unknown" ? (
                  <Badge variant="secondary" className="shrink-0 text-xs">Unknown</Badge>
                ) : r.available ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-semibold text-foreground">{formatUSD(r.price)}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-2.5 border-violet-500/40 text-violet-300 hover:bg-violet-500/15 hover:text-violet-200"
                      onClick={() => addDomain(r)}
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" /> Add
                    </Button>
                  </div>
                ) : (
                  <Badge variant="secondary" className="shrink-0 text-xs">Taken</Badge>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
