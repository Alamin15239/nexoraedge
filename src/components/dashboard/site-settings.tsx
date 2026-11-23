"use client";

/* Site settings (Vercel-style project page):
   - Domains: add domains from any provider, get the exact DNS records to
     create, automatic DoH verification (Pending → Verified → Active).
   - Environment variables: build-time variables injected into NexoraEdge
     remote builds on GitHub Actions, stored per site. */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft, CheckCircle2, Clock, Copy, ExternalLink, Eye, EyeOff, Globe2,
  KeyRound, Loader2, Plus, RefreshCw, Trash2, XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { SiteDomainItem, SiteDomainStatus, SiteEnvVarItem, SiteItem } from "@/lib/types";

/* ---------- helpers ---------- */

const CNAME_TARGET = "cname.nexoraedge.digital";

function copyText(value: string, label: string) {
  navigator.clipboard?.writeText(value).then(
    () => toast.success(`${label} copied`),
    () => toast.error("Could not copy — select the text manually")
  );
}

function txtRecordName(domain: string): string {
  return `_nexora-verify.${domain}`;
}

function txtRecordValue(token: string): string {
  return `nexora-verify=${token}`;
}

function DomainChip({ status }: { status: SiteDomainStatus }) {
  const map: Record<SiteDomainStatus, { label: string; className: string; icon: React.ReactNode }> = {
    PENDING: {
      label: "Pending DNS",
      className: "bg-amber-400/10 text-amber-300 border-amber-400/30",
      icon: <Clock className="h-3 w-3" />,
    },
    VERIFIED: {
      label: "Verified",
      className: "bg-cyan-400/10 text-cyan-300 border-cyan-400/30",
      icon: <CheckCircle2 className="h-3 w-3" />,
    },
    ACTIVE: {
      label: "Active",
      className: "bg-emerald-400/10 text-emerald-300 border-emerald-400/30",
      icon: <CheckCircle2 className="h-3 w-3" />,
    },
    FAILED: {
      label: "Check failed",
      className: "bg-rose-400/10 text-rose-300 border-rose-400/30",
      icon: <XCircle className="h-3 w-3" />,
    },
  };
  const s = map[status];
  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium", s.className)}>
      {s.icon} {s.label}
    </Badge>
  );
}

function RecordRow({ type, name, value }: { type: string; name: string; value: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-xs">
      <span className="text-[10px] font-bold tracking-wider text-violet-300 w-10 shrink-0">{type}</span>
      <span className="text-slate-300 truncate max-w-48 sm:max-w-none" title={name}>{name}</span>
      <span className="flex-1 min-w-40 truncate text-cyan-300" title={value}>{value}</span>
      <Button
        size="icon"
        variant="ghost"
        className="h-6 w-6 text-muted-foreground hover:text-foreground"
        aria-label="Copy record value"
        onClick={() => copyText(value, `${type} value`)}
      >
        <Copy className="h-3 w-3" />
      </Button>
    </div>
  );
}

function DnsInstructions({ d }: { d: SiteDomainItem }) {
  const isApex = d.domain.split(".").length === 2;
  const providerManaged = d.dnsProvider === "vercel";
  const records = d.dnsRecords ?? [];
  return (
    <div className="mt-3 space-y-2 rounded-xl border border-white/10 bg-[#0a0f1c] p-3">
      <p className="text-xs text-muted-foreground flex items-center gap-1.5">
        <Globe2 className="h-3 w-3 text-cyan-400" />
        {providerManaged
          ? "At your DNS provider, create the DNS record(s) recommended by Vercel:"
          : <>At your DNS provider (Namecheap, GoDaddy, or another provider), create <span className="text-foreground font-medium">one</span> of:</>}
      </p>
      {providerManaged ? (
        records.length > 0
          ? records.map((record, index) => <RecordRow key={index} type={record.type} name={record.name} value={record.value} />)
          : <p className="text-xs text-amber-300">Vercel DNS recommendations are temporarily unavailable. Use the domain's Vercel project settings to view the required records, then check again.</p>
      ) : (
        <>
          <RecordRow type="CNAME" name={isApex ? `${d.domain} (ALIAS/ANAME if CNAME is blocked)` : d.domain} value={CNAME_TARGET} />
          <RecordRow type="TXT" name={txtRecordName(d.domain)} value={txtRecordValue(d.verificationToken)} />
        </>
      )}
      <p className="text-[11px] text-muted-foreground/80">
        {providerManaged
          ? "NexoraEdge checks the Vercel project assignment and DNS configuration automatically. Do not use NexoraEdge's CNAME or TXT challenge for this domain."
          : "NexoraEdge re-checks DNS automatically every few seconds while this page is open. Either record verifies the domain — TXT is the reliable path for apex domains."}
      </p>
    </div>
  );
}

function DomainRow({
  d,
  busy,
  onCheck,
  onDelete,
}: {
  d: SiteDomainItem;
  busy: boolean;
  onCheck: () => void;
  onDelete: () => void;
}) {
  const needsRecords = d.status === "PENDING" || d.status === "FAILED";
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-400/10 shrink-0">
            <Globe2 className="h-4 w-4 text-cyan-400" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium truncate">{d.domain}</p>
            <p className="text-xs text-muted-foreground truncate">
              {d.status === "VERIFIED" && `Verified via ${d.recordType ?? "DNS"} — serves as soon as traffic arrives`}
              {d.status === "ACTIVE" && "Live and serving your site"}
              {d.status === "PENDING" && (d.dnsError ?? "Waiting for DNS records to propagate")}
              {d.status === "FAILED" && (d.dnsError ?? "Verification failed — re-check your records")}
              {d.lastCheckedAt && ` · checked ${new Date(d.lastCheckedAt).toLocaleTimeString()}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <DomainChip status={d.status} />
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2.5 border-white/15 hover:bg-white/5"
            disabled={busy}
            onClick={onCheck}
          >
            <RefreshCw className={cn("h-3.5 w-3.5 mr-1", busy && "animate-spin")} />
            Check now
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2.5 border-white/15 hover:bg-destructive/10 hover:text-destructive"
            disabled={busy}
            onClick={onDelete}
            aria-label={`Remove ${d.domain}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {needsRecords && <DnsInstructions d={d} />}
    </li>
  );
}

function EnvRow({ v, busy, onDelete }: { v: SiteEnvVarItem; busy: boolean; onDelete: () => void }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-400/10 shrink-0">
          <KeyRound className="h-4 w-4 text-violet-400" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium font-mono truncate">{v.key}</p>
          <p className="text-xs text-muted-foreground font-mono truncate">
            {v.isSecret && !revealed ? "••••••••••••" : v.value}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {v.isSecret && (
          <Button
            size="icon"
            variant="outline"
            className="h-8 w-8 border-white/15 hover:bg-white/5"
            aria-label={revealed ? "Hide value" : "Reveal value"}
            onClick={() => setRevealed((r) => !r)}
          >
            {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </Button>
        )}
        <Button
          size="icon"
          variant="outline"
          className="h-8 w-8 border-white/15 hover:bg-destructive/10 hover:text-destructive"
          disabled={busy}
          onClick={onDelete}
          aria-label={`Delete ${v.key}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </li>
  );
}

/* ---------- main panel ---------- */

export function SiteSettingsPanel({ site, onBack }: { site: SiteItem; onBack: () => void }) {
  const [tab, setTab] = useState<"domains" | "env">("domains");

  const [domains, setDomains] = useState<SiteDomainItem[] | null>(null);
  const [domainInput, setDomainInput] = useState("");
  const [addingDomain, setAddingDomain] = useState(false);
  const [busyDomainId, setBusyDomainId] = useState<string | null>(null);
  const verifyingRef = useRef(false);

  const [envVars, setEnvVars] = useState<SiteEnvVarItem[] | null>(null);
  const [envKey, setEnvKey] = useState("");
  const [envValue, setEnvValue] = useState("");
  const [envSecret, setEnvSecret] = useState(false);
  const [addingEnv, setAddingEnv] = useState(false);
  const [busyEnvId, setBusyEnvId] = useState<string | null>(null);

  const loadDomains = useCallback(async () => {
    try {
      const res = await fetch(`/api/account/sites/${site.id}/domains`);
      if (!res.ok) return;
      const data = await res.json();
      setDomains(data.domains);
    } catch {
      // transient — keep the current list
    }
  }, [site.id]);

  const loadEnv = useCallback(async () => {
    try {
      const res = await fetch(`/api/account/sites/${site.id}/env`);
      if (!res.ok) return;
      const data = await res.json();
      setEnvVars(data.envVars);
    } catch {
      // transient — keep the current list
    }
  }, [site.id]);

  useEffect(() => {
    void loadDomains();
    void loadEnv();
  }, [loadDomains, loadEnv]);

  // Automatic DNS re-verification: while any domain is pending, poll the
  // verify endpoint every 10s until it flips to VERIFIED/ACTIVE.
  const hasPending = (domains ?? []).some((d) => d.status === "PENDING");
  useEffect(() => {
    if (!hasPending) return;
    const t = setInterval(async () => {
      if (verifyingRef.current) return;
      const pending = (domains ?? []).filter((d) => d.status === "PENDING");
      if (pending.length === 0) return;
      verifyingRef.current = true;
      try {
        const results = await Promise.all(
          pending.map((d) =>
            fetch(`/api/account/sites/${site.id}/domains/${d.id}/verify`, { method: "POST" })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null)
          )
        );
        let changed = false;
        setDomains((prev) => {
          if (!prev) return prev;
          const next = prev.map((row) => {
            const idx = pending.findIndex((p) => p.id === row.id);
            const updated = idx >= 0 ? results[idx]?.domain : null;
            if (updated && updated.status !== row.status) changed = true;
            return updated
              ? { ...row, ...updated, dnsProvider: row.dnsProvider, dnsRecords: row.dnsRecords }
              : row;
          });
          return changed ? next : prev;
        });
        if (changed) toast.success("Domain DNS verified — it is now routed to your site");
      } finally {
        verifyingRef.current = false;
      }
    }, 10000);
    return () => clearInterval(t);
  }, [hasPending, domains, site.id]);

  /* ---------- domain actions ---------- */

  async function addDomain() {
    const domain = domainInput.trim();
    if (!domain) return;
    setAddingDomain(true);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/domains`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not add the domain");
        return;
      }
      toast.success(`${domain} added`, {
        description: "Follow the DNS instructions shown below — verification runs automatically.",
      });
      setDomainInput("");
      setDomains((prev) => [data.domain, ...(prev ?? [])]);
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setAddingDomain(false);
    }
  }

  async function checkDomain(d: SiteDomainItem) {
    setBusyDomainId(d.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/domains/${d.id}/verify`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not check the domain");
        return;
      }
      setDomains((prev) => prev?.map((row) => (
        row.id === d.id && data.domain
          ? { ...row, ...data.domain, dnsProvider: row.dnsProvider, dnsRecords: row.dnsRecords }
          : row
      )) ?? prev);
      if (data.domain?.status === "VERIFIED" || data.domain?.status === "ACTIVE") {
        toast.success(`${d.domain} verified`, { description: data.outcome?.message });
      } else {
        toast.info(data.outcome?.message ?? "Records not found yet — NexoraEdge keeps checking automatically");
      }
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyDomainId(null);
    }
  }

  async function deleteDomain(d: SiteDomainItem) {
    setBusyDomainId(d.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/domains/${d.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Could not remove the domain");
        return;
      }
      toast.success(`${d.domain} removed`);
      setDomains((prev) => prev?.filter((row) => row.id !== d.id) ?? prev);
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyDomainId(null);
    }
  }

  /* ---------- env actions ---------- */

  async function saveEnvVar() {
    const key = envKey.trim();
    const value = envValue;
    if (!key || !value) return;
    setAddingEnv(true);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/env`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key, value, isSecret: envSecret }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not save the variable");
        return;
      }
      toast.success(`${key} saved`, { description: "Injected into your next NexoraEdge build automatically." });
      setEnvKey("");
      setEnvValue("");
      setEnvSecret(false);
      setEnvVars((prev) => {
        const rest = (prev ?? []).filter((v) => v.key !== key);
        return [...rest, data.envVar].sort((a, b) => a.key.localeCompare(b.key));
      });
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setAddingEnv(false);
    }
  }

  async function deleteEnvVar(v: SiteEnvVarItem) {
    setBusyEnvId(v.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/env/${v.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Could not delete the variable");
        return;
      }
      toast.success(`${v.key} deleted`);
      setEnvVars((prev) => prev?.filter((row) => row.id !== v.id) ?? prev);
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyEnvId(null);
    }
  }

  /* ---------- render ---------- */

  return (
    <div className="space-y-5 max-w-5xl">
      {/* header */}
      <Card className="border-white/10 bg-[#101624]">
        <CardHeader className="pb-4">
          <CardTitle className="text-base flex flex-wrap items-center gap-2.5">
            <Button size="icon" variant="ghost" className="h-7 w-7 -ml-1.5" onClick={onBack} aria-label="Back to deployments">
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <Globe2 className="h-4 w-4 text-cyan-400 shrink-0" />
            <span className="truncate">{site.name}</span>
            <span className="text-xs font-normal text-muted-foreground">· settings</span>
            {site.status === "ACTIVE" && (
              <a
                href={site.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-cyan-300 hover:text-cyan-200 font-normal inline-flex items-center gap-1 ml-1"
              >
                nexoraedge.digital{site.url} <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="pb-4">
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className={cn(
                "border-white/15 hover:bg-white/5 cursor-pointer",
                tab === "domains" && "border-violet-500/40 bg-violet-500/10 text-foreground hover:bg-violet-500/15"
              )}
              onClick={() => setTab("domains")}
            >
              <Globe2 className="h-3.5 w-3.5 mr-1.5" /> Domains
              {domains && domains.length > 0 && <Badge variant="outline" className="ml-1.5 text-[10px] px-1.5 py-0 border-white/15 text-muted-foreground">{domains.length}</Badge>}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={cn(
                "border-white/15 hover:bg-white/5 cursor-pointer",
                tab === "env" && "border-violet-500/40 bg-violet-500/10 text-foreground hover:bg-violet-500/15"
              )}
              onClick={() => setTab("env")}
            >
              <KeyRound className="h-3.5 w-3.5 mr-1.5" /> Environment variables
              {envVars && envVars.length > 0 && <Badge variant="outline" className="ml-1.5 text-[10px] px-1.5 py-0 border-white/15 text-muted-foreground">{envVars.length}</Badge>}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* domains tab */}
      {tab === "domains" && (
        <Card className="border-white/10 bg-[#101624]">
          <CardHeader className="pb-4">
            <CardTitle className="text-base">Custom domains</CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Bring a domain from any provider. Add it here, create the DNS record shown below, and NexoraEdge verifies it automatically — no manual refresh needed.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-2">
              <Input
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="www.yourdomain.com"
                className="bg-background/60 border-white/10"
                aria-label="Domain name"
                onKeyDown={(e) => { if (e.key === "Enter") addDomain(); }}
              />
              <Button
                onClick={addDomain}
                disabled={addingDomain || !domainInput.trim()}
                className="shrink-0 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 font-semibold"
              >
                {addingDomain ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 mr-1.5" />}
                Add domain
              </Button>
            </div>

            {!domains ? (
              <div className="space-y-2.5">
                <Skeleton className="h-16 w-full bg-white/5" />
                <Skeleton className="h-16 w-full bg-white/5" />
              </div>
            ) : domains.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No custom domains yet — your site is live at <span className="text-foreground">nexoraedge.digital{site.url}</span>
              </p>
            ) : (
              <ul className="space-y-3">
                {domains.map((d) => (
                  <DomainRow
                    key={d.id}
                    d={d}
                    busy={busyDomainId === d.id}
                    onCheck={() => checkDomain(d)}
                    onDelete={() => deleteDomain(d)}
                  />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      {/* env tab */}
      {tab === "env" && (
        <Card className="border-white/10 bg-[#101624]">
          <CardHeader className="pb-4">
            <CardTitle className="text-base">Environment variables</CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Injected into your NexoraEdge builds on GitHub Actions at build time. <span className="text-foreground">NEXT_PUBLIC_*</span> variables are baked into static output; secrets are stored masked and never shown in build logs.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_1.6fr_auto] sm:items-start">
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">Key</label>
                <Input
                  value={envKey}
                  onChange={(e) => setEnvKey(e.target.value)}
                  placeholder="DATABASE_URL"
                  className="bg-background/60 border-white/10 font-mono"
                  aria-label="Variable key"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">Value</label>
                <Input
                  value={envValue}
                  onChange={(e) => setEnvValue(e.target.value)}
                  type={envSecret ? "password" : "text"}
                  placeholder="postgres://user:pass@host:5432/db"
                  className="bg-background/60 border-white/10 font-mono"
                  aria-label="Variable value"
                  onKeyDown={(e) => { if (e.key === "Enter") saveEnvVar(); }}
                />
              </div>
              <Button
                onClick={saveEnvVar}
                disabled={addingEnv || !envKey.trim() || !envValue}
                className="sm:mt-[22px] shrink-0 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 font-semibold"
              >
                {addingEnv ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 mr-1.5" />}
                Save
              </Button>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer w-fit">
              <Checkbox checked={envSecret} onCheckedChange={(c) => setEnvSecret(c === true)} className="border-white/20" />
              Mark as secret (value masked in the dashboard)
            </label>

            {!envVars ? (
              <div className="space-y-2.5">
                <Skeleton className="h-14 w-full bg-white/5" />
                <Skeleton className="h-14 w-full bg-white/5" />
              </div>
            ) : envVars.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No environment variables yet — add keys like <span className="font-mono text-foreground">NEXT_PUBLIC_API_URL</span> and they reach your next build.
              </p>
            ) : (
              <ul className="space-y-3">
                {envVars.map((v) => (
                  <EnvRow key={v.id} v={v} busy={busyEnvId === v.id} onDelete={() => deleteEnvVar(v)} />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
