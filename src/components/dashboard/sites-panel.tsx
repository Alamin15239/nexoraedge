"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { GitBranch, Globe2, Loader2, Plus, RefreshCw, Trash2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { SiteItem } from "@/lib/types";
import { cn } from "@/lib/utils";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

function siteBadge(status: string) {
  return status === "ACTIVE" ? (
    <Badge variant="outline" className="bg-cyan-400/10 text-cyan-300 border-cyan-400/25">Live</Badge>
  ) : (
    <Badge variant="outline" className="bg-rose-400/10 text-rose-300 border-rose-400/25">Failed</Badge>
  );
}

export function SitesPanel() {
  const [sites, setSites] = useState<SiteItem[] | null>(null);
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("");
  const [subdomain, setSubdomain] = useState("");
  const [deploying, setDeploying] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/account/sites");
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      setSites(data.sites);
    } catch {
      toast.error("Could not load your sites");
      setSites([]);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function deploy(e: React.FormEvent) {
    e?.preventDefault();
    if (!repoUrl.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/account/sites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoUrl: repoUrl.trim(), branch: branch.trim() || undefined, subdomain: subdomain.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Deployment failed");
        return;
      }
      toast.success(data.message ?? "Site deployed");
      if (data.deploy?.warnings?.length) {
        toast.warning("Deploy finished with warnings", { description: data.deploy.warnings.join(" · ") });
      }
      setRepoUrl("");
      setBranch("");
      setSubdomain("");
      await load();
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setDeploying(false);
    }
  }

  async function redeploy(site: SiteItem) {
    setBusyId(site.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/redeploy`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Redeploy failed");
        await load();
        return;
      }
      toast.success(data.message ?? "Redeployed");
      await load();
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyId(null);
    }
  }

  async function remove(site: SiteItem) {
    setBusyId(site.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Could not delete the site");
        return;
      }
      toast.success(`${site.name} deleted`);
      setSites((prev) => prev?.filter((s) => s.id !== site.id) ?? null);
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <Card className="border-white/10 bg-[#101624]">
        <CardHeader className="pb-4">
          <CardTitle className="text-base flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-violet-400" /> Connect a Git repository
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={deploy} className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="github.com/owner/my-site"
                className="bg-background/60 border-white/10 sm:col-span-3"
                aria-label="GitHub repository"
              />
              <Input
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="Branch (default)"
                className="bg-background/60 border-white/10"
                aria-label="Branch"
              />
              <Input
                value={subdomain}
                onChange={(e) => setSubdomain(e.target.value)}
                placeholder="Subdomain (from repo name)"
                className="bg-background/60 border-white/10"
                aria-label="Subdomain"
              />
              <p className="hidden sm:block text-xs text-muted-foreground self-center">
                Your site goes live at <span className="text-foreground">nexoraedge.digital/s/…</span>
              </p>
            </div>
            <Button
              type="submit"
              disabled={deploying}
              className="h-10 px-5 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 self-start"
            >
              {deploying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 mr-1.5" />}
              {deploying ? "Deploying…" : "Deploy"}
            </Button>
          </form>
          <p className="mt-3 text-xs text-muted-foreground">
            Public GitHub repositories with a static site (index.html). Build outputs in <code>docs/</code>, <code>public/</code>, <code>dist/</code> or <code>build/</code> are detected automatically.
            Limits: 400 files · 100 KB per file · 6 MB per site.
          </p>
        </CardContent>
      </Card>

      <Card className="border-white/10 bg-[#101624]">
        <CardHeader className="pb-4">
          <CardTitle className="text-base">My sites</CardTitle>
        </CardHeader>
        <CardContent>
          {!sites ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full bg-white/5" />
              <Skeleton className="h-16 w-full bg-white/5" />
            </div>
          ) : sites.length === 0 ? (
            <div className="py-10 text-center">
              <p className="font-medium">No sites yet</p>
              <p className="mt-1.5 text-sm text-muted-foreground max-w-sm mx-auto">
                Connect a public GitHub repo above and your site goes live instantly on NexoraEdge.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {sites.map((s) => (
                <li key={s.id} className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-400/10 shrink-0">
                        <Globe2 className="h-4 w-4 text-violet-400" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{s.name}</p>
                        <a
                          href={s.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1"
                        >
                          nexoraedge.digital{s.url} <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {siteBadge(s.status)}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 px-2.5 border-white/15 hover:bg-white/5"
                        disabled={busyId === s.id}
                        onClick={() => redeploy(s)}
                      >
                        {busyId === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1" />}
                        Redeploy
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className={cn("h-8 px-2.5 border-white/15 hover:bg-destructive/10 hover:text-destructive")}
                        disabled={busyId === s.id}
                        onClick={() => remove(s)}
                        aria-label={`Delete ${s.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="truncate max-w-60">{s.repoUrl}</span>
                    <span>branch {s.branch}</span>
                    <span>{s.fileCount} files</span>
                    <span>{formatBytes(s.totalSize)}</span>
                  </div>
                  {s.status === "FAILED" && s.lastError && (
                    <p className="mt-2 text-xs text-rose-300/90">{s.lastError}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
