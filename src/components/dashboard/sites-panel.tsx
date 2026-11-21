"use client";

/* Vercel-style deployments panel:
   connect GitHub → pick a repo → pick a branch → deploy, with a live
   streaming build log (status: queued / building / deploying / ready /
   failed / canceled) polled from the pipeline in real time. */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  GitBranch, Globe2, Loader2, RefreshCw, Trash2, ExternalLink, Plus,
  Rocket, CheckCircle2, XCircle, X, Search, Github, Link2, Terminal, Settings2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import type {
  DeploymentItem, DeploymentLogLine, DeploymentStatusValue,
  GithubRepoItem, SiteItem,
} from "@/lib/types";
import { SiteSettingsPanel } from "@/components/dashboard/site-settings";
import { usernameProblem } from "@/lib/github";
import { cn } from "@/lib/utils";

/* ---------- helpers ---------- */

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function clockOf(iso: string): string {
  const d = new Date(iso);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function durationOf(d: DeploymentItem): string {
  const end = d.finishedAt ? new Date(d.finishedAt).getTime() : Date.now();
  return `${Math.max(0, (end - new Date(d.createdAt).getTime()) / 1000).toFixed(1)}s`;
}

const ACTIVE_STATUSES = new Set<DeploymentStatusValue>(["QUEUED", "BUILDING", "DEPLOYING"]);

function StatusChip({ status, big }: { status: DeploymentStatusValue; big?: boolean }) {
  const map: Record<DeploymentStatusValue, { label: string; className: string; spin?: boolean; pulse?: boolean }> = {
    QUEUED: { label: "Queued", className: "bg-white/5 text-slate-300 border-white/15" },
    BUILDING: { label: "Building", className: "bg-amber-400/10 text-amber-300 border-amber-400/30", pulse: true },
    DEPLOYING: { label: "Deploying", className: "bg-cyan-400/10 text-cyan-300 border-cyan-400/30", pulse: true },
    SUCCESS: { label: "Ready", className: "bg-emerald-400/10 text-emerald-300 border-emerald-400/30" },
    IMAGE_READY: { label: "Image ready", className: "bg-violet-400/10 text-violet-300 border-violet-400/30" },
    LIVE: { label: "Live", className: "bg-emerald-400/10 text-emerald-300 border-emerald-400/30" },
    FAILED: { label: "Failed", className: "bg-rose-400/10 text-rose-300 border-rose-400/30" },
    CANCELED: { label: "Canceled", className: "bg-white/5 text-slate-400 border-white/10" },
  };
  const s = map[status] ?? { label: status, className: "bg-white/5 text-muted-foreground border-white/10" };
  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium", s.className, big && "text-sm px-3 py-1")}>
      {s.pulse && <span className={cn("h-2 w-2 rounded-full animate-pulse", status === "BUILDING" ? "bg-amber-400" : "bg-cyan-400")} />}
      {s.label}
    </Badge>
  );
}

function LogLineRow({ line }: { line: DeploymentLogLine }) {
  return (
    <div className="flex gap-2 leading-5">
      <span className="text-slate-500 select-none shrink-0">{clockOf(line.createdAt)}</span>
      <span
        className={cn(
          "min-w-0 break-words",
          line.level === "step" && "text-cyan-300 font-semibold",
          line.level === "info" && "text-slate-300",
          line.level === "warn" && "text-amber-300",
          line.level === "error" && "text-rose-300 font-medium"
        )}
      >
        {line.level === "step" && <span className="text-cyan-400 mr-1">▸</span>}
        {line.level === "error" && <span className="mr-1">✖</span>}
        {line.message}
      </span>
    </div>
  );
}

/* ---------- main panel ---------- */

type View = "list" | "deploy" | "monitor" | "site";

interface GhState {
  appInstalled?: boolean;
  appAccount?: string | null;
  appConfigured?: boolean;
  appSlug?: string | null;
  connected: boolean;
  ghUser: string | null;
  hasPrivateAccess: boolean;
}

export function SitesPanel() {
  const [view, setView] = useState<View>("list");
  const [gh, setGh] = useState<GhState | null>(null);

  // deployments list
  const [deployments, setDeployments] = useState<DeploymentItem[] | null>(null);
  const [sites, setSites] = useState<SiteItem[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // deploy wizard
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [repos, setRepos] = useState<GithubRepoItem[] | null>(null);
  const [reposError, setReposError] = useState<string | null>(null);
  const [repoSearch, setRepoSearch] = useState("");
  const [selectedRepo, setSelectedRepo] = useState<GithubRepoItem | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branch, setBranch] = useState("");
  const [subdomain, setSubdomain] = useState("");
  const [deploying, setDeploying] = useState(false);

  // monitor
  const [monitorId, setMonitorId] = useState<string | null>(null);
  const [deployment, setDeployment] = useState<DeploymentItem | null>(null);
  const [logs, setLogs] = useState<DeploymentLogLine[]>([]);
  const [now, setNow] = useState(Date.now());

  // site settings (domains + environment variables)
  const [settingsSite, setSettingsSite] = useState<SiteItem | null>(null);

  const sinceRef = useRef(0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const termRef = useRef<HTMLDivElement | null>(null);

  const loadLists = useCallback(async () => {
    try {
      const [d, s] = await Promise.all([
        fetch("/api/deployments").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        fetch("/api/account/sites").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      ]);
      setDeployments(d.deployments);
      setSites(s.sites);
    } catch {
      toast.error("Could not load your deployments");
      setDeployments([]);
      setSites([]);
    }
  }, []);

  // initial load: connection state + lists
  useEffect(() => {
    fetch("/api/github/status")
      .then((r) => (r.ok ? r.json() : { connected: false, ghUser: null, hasPrivateAccess: false }))
      .then((data: GhState) => setGh(data))
      .catch(() => setGh({ connected: false, ghUser: null, hasPrivateAccess: false }));
    void (async () => {
      try {
        const [d, s] = await Promise.all([
          fetch("/api/deployments").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
          fetch("/api/account/sites").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        ]);
        setDeployments(d.deployments);
        setSites(s.sites);
      } catch {
        toast.error("Could not load your deployments");
        setDeployments([]);
        setSites([]);
      }
    })();
  }, []);

  // list auto-refresh while any deployment is in flight
  const hasActive = (deployments ?? []).some((d) => ACTIVE_STATUSES.has(d.status));
  useEffect(() => {
    if (!hasActive) return;
    const t = setInterval(loadLists, 3000);
    return () => clearInterval(t);
  }, [hasActive, loadLists]);

  // live monitor polling (cursor-based log streaming)
  useEffect(() => {
    if (!monitorId || !deployment || !ACTIVE_STATUSES.has(deployment.status)) return;
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/deployments/${monitorId}?since=${sinceRef.current}`);
        if (!res.ok) return;
        const data = await res.json();
        setDeployment(data.deployment);
        if (data.logs?.length) {
          sinceRef.current = data.logs[data.logs.length - 1].id;
          setLogs((prev) => [...prev, ...data.logs]);
        }
      } catch {
        // transient network error — keep polling
      }
    }, 1200);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [monitorId, deployment?.status]);

  // elapsed ticker while a deployment is running
  useEffect(() => {
    if (!deployment || !ACTIVE_STATUSES.has(deployment.status)) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [deployment?.status]);

  // terminal auto-scroll
  useEffect(() => {
    termRef.current?.scrollTo({ top: termRef.current.scrollHeight });
  }, [logs.length]);

  /* ---------- GitHub connect ---------- */

  async function loadRepos(owner?: string) {
    setRepos(null);
    setReposError(null);
    try {
      const url = owner ? `/api/github/repos?owner=${encodeURIComponent(owner)}` : "/api/github/repos";
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) {
        setReposError(data.error ?? "Could not load repositories");
        setRepos([]);
        return;
      }
      setRepos(data.repos);
    } catch {
      setReposError("Network error while loading repositories");
      setRepos([]);
    }
  }

  async function connect(withToken: boolean) {
    // A typed token always wins: anonymous GitHub requests share 60/hour
    // across this platform's IP, so the username-only path dies fast.
    if (!withToken && token.trim()) {
      withToken = true;
      toast.info("Using your personal access token — it has a far higher rate limit than anonymous lookups.");
    }
    if (!withToken) {
      // Instant client-side guard — the classic mistake is typing an email.
      const problem = usernameProblem(username);
      if (problem) {
        toast.error(problem);
        return;
      }
    }
    setConnecting(true);
    try {
      const res = await fetch("/api/github/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withToken ? { token } : { username }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not connect GitHub");
        return;
      }
      setGh({ connected: true, ghUser: data.ghUser, hasPrivateAccess: Boolean(data.hasPrivateAccess) });
      toast.success(`Connected to GitHub as ${data.ghUser}`, {
        description: data.hasPrivateAccess ? "Private repositories are available." : "Public repositories only — add a token for private repos.",
      });
      setToken("");
      await loadRepos(data.hasPrivateAccess ? undefined : data.ghUser);
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    await fetch("/api/github/connect", { method: "DELETE" });
    setGh({ connected: false, ghUser: null, hasPrivateAccess: false });
    setRepos(null);
    setSelectedRepo(null);
    toast.success("GitHub disconnected");
  }

  async function detachApp() {
    await fetch("/api/github/app", { method: "DELETE" });
    setGh((prev) => (prev ? { ...prev, appInstalled: false, appAccount: null } : prev));
    setRepos(null);
    setSelectedRepo(null);
    toast.success("GitHub App connection removed");
  }

  /* ---------- deploy wizard ---------- */

  async function pickRepo(r: GithubRepoItem) {
    setSelectedRepo(r);
    setSubdomain(r.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30));
    setBranches([]);
    setBranch("");
    setBranchesLoading(true);
    try {
      const res = await fetch(`/api/github/branches?owner=${encodeURIComponent(r.fullName.split("/")[0])}&repo=${encodeURIComponent(r.name)}`);
      const data = await res.json();
      if (res.ok && data.branches?.length) {
        setBranches(data.branches);
        setBranch(data.branches.includes(r.defaultBranch) ? r.defaultBranch : data.branches[0]);
      } else {
        toast.error(data.error ?? "Could not load branches");
      }
    } catch {
      toast.error("Network error while loading branches");
    } finally {
      setBranchesLoading(false);
    }
  }

  async function startDeploy() {
    if (!selectedRepo) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/deployments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          owner: selectedRepo.fullName.split("/")[0],
          repo: selectedRepo.name,
          branch: branch || undefined,
          subdomain: subdomain.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not start the deployment");
        return;
      }
      toast.success("Deployment queued");
      openMonitor(data.deploymentId);
      await loadLists();
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setDeploying(false);
    }
  }

  /* ---------- monitor + list actions ---------- */

  function openMonitor(id: string) {
    sinceRef.current = 0;
    setLogs([]);
    setDeployment(null);
    setMonitorId(id);
    setView("monitor");
    // fetch immediately so the header shows without waiting for the first tick
    fetch(`/api/deployments/${id}?since=0`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        setDeployment(data.deployment);
        if (data.logs?.length) {
          sinceRef.current = data.logs[data.logs.length - 1].id;
          setLogs(data.logs);
        }
      });
  }

  async function cancel() {
    if (!monitorId) return;
    await fetch(`/api/deployments/${monitorId}/cancel`, { method: "POST" });
    toast.info("Cancel requested — the runner will stop at the next checkpoint");
  }

  async function redeploy(d: DeploymentItem | { siteId: string }) {
    const siteId = d.siteId;
    setBusyId(siteId);
    try {
      const res = await fetch("/api/deployments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteId }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not redeploy");
        return;
      }
      toast.success("Redeploy queued");
      openMonitor(data.deploymentId);
      await loadLists();
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyId(null);
    }
  }

  async function runtimeControl(site: SiteItem, action: "start" | "stop") {
    setBusyId(site.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}/runtime`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? `Could not ${action} the app`);
        return;
      }
      toast.success(
        action === "start"
          ? data.state === "RUNNING"
            ? "App is running"
            : "App starting — the first visit may take up to a minute"
          : "App stopped — no runtime charges until the next visit"
      );
      await loadLists();
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyId(null);
    }
  }

  async function removeSite(site: SiteItem) {
    setBusyId(site.id);
    try {
      const res = await fetch(`/api/account/sites/${site.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Could not delete the site");
        return;
      }
      toast.success(`${site.name} deleted`);
      setSites((prev) => prev?.filter((s) => s.id !== site.id) ?? null);
      await loadLists();
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setBusyId(null);
    }
  }

  /* ---------- render ---------- */

  if (view === "site" && settingsSite) {
    return (
      <SiteSettingsPanel
        site={settingsSite}
        onBack={() => {
          setSettingsSite(null);
          setView("list");
          void loadLists();
        }}
      />
    );
  }

  if (view === "monitor" && monitorId) {
    const active = deployment ? ACTIVE_STATUSES.has(deployment.status) : true;
    const elapsed = deployment
      ? ((deployment.finishedAt ? new Date(deployment.finishedAt).getTime() : now) - new Date(deployment.createdAt).getTime()) / 1000
      : 0;
    return (
      <div className="space-y-5 max-w-5xl">
        <Card className="border-white/10 bg-[#101624]">
          <CardHeader className="flex flex-row items-start justify-between gap-3 pb-4">
            <div className="min-w-0">
              <CardTitle className="text-base flex items-center gap-2.5 flex-wrap">
                <Rocket className="h-4 w-4 text-violet-400 shrink-0" />
                <span className="truncate">
                  {deployment ? `${deployment.owner}/${deployment.repo}` : "Deployment"}
                </span>
                <span className="text-xs font-normal text-muted-foreground">#{monitorId.slice(0, 8).toUpperCase()}</span>
              </CardTitle>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1"><GitBranch className="h-3 w-3" /> {deployment?.branch ?? "…"}</span>
                {deployment?.commitSha && (
                  <a
                    href={`${deployment.repoUrl}/commit/${deployment.commitSha}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-cyan-300 hover:text-cyan-200 font-mono"
                  >
                    {deployment.commitSha.slice(0, 7)}
                  </a>
                )}
                {deployment?.commitMessage && <span className="truncate max-w-72">“{deployment.commitMessage}”</span>}
                {deployment && <span>{elapsed.toFixed(0)}s elapsed</span>}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {deployment ? <StatusChip status={deployment.status} big /> : <Skeleton className="h-8 w-24 bg-white/5" />}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div
              ref={termRef}
              className="rounded-xl border border-white/10 bg-[#0a0f1c] p-4 font-mono text-xs max-h-96 overflow-y-auto"
              aria-live="polite"
            >
              {logs.length === 0 ? (
                <p className="text-slate-500 flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for build runner output…
                </p>
              ) : (
                <div className="space-y-0.5">
                  {logs.map((l) => <LogLineRow key={l.id} line={l} />)}
                  {active && (
                    <div className="text-slate-500 flex items-center gap-2 mt-1">
                      <Loader2 className="h-3 w-3 animate-spin" /> running…
                    </div>
                  )}
                </div>
              )}
            </div>

            {deployment?.status === "FAILED" && deployment.error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3">
                <p className="text-sm font-medium text-rose-300 flex items-center gap-2">
                  <XCircle className="h-4 w-4 shrink-0" /> Build failed
                </p>
                <p className="mt-1 text-sm text-rose-200/80">{deployment.error}</p>
              </div>
            )}
            {deployment?.status === "IMAGE_READY" && (
              <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-3">
                <p className="text-sm font-medium text-violet-300 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" /> Container image built — recorded on NexoraEdge
                </p>
                <p className="mt-1 text-xs text-violet-200/80 font-mono break-all">
                  {deployment.imageDigest ?? deployment.imageRef ?? ""}
                </p>
                <p className="mt-1.5 text-xs text-violet-200/60">
                  Running the image (live site) needs a container runtime — coming soon to NexoraEdge. For now the
                  built image is safely stored in GHCR.
                </p>
              </div>
            )}
            {deployment?.status === "LIVE" && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" /> Live on AWS Fargate (scale-to-zero)
                </p>
                {deployment.url && (
                  <Button size="sm" onClick={() => window.open(deployment.url!, "_blank")} className="bg-emerald-500 hover:bg-emerald-400 text-white border-0 font-semibold">
                    Visit site <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
                  </Button>
                )}
                <p className="w-full text-xs text-emerald-200/60">
                  The container starts on your first visit (~30–60s wake page) and stops again from the site list — stopped tasks cost $0.
                </p>
              </div>
            )}
            {deployment?.status === "SUCCESS" && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" /> Deployment ready — {deployment.fileCount} files, {formatBytes(deployment.totalSize)}
                </p>
                {deployment.url && (
                  <Button size="sm" onClick={() => window.open(deployment.url!, "_blank")} className="bg-emerald-500 hover:bg-emerald-400 text-white border-0 font-semibold">
                    Visit site <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
                  </Button>
                )}
              </div>
            )}
            {deployment && deployment.warnings.length > 0 && deployment.status !== "SUCCESS" && (
              <p className="text-xs text-amber-300/80">{deployment.warnings.join(" · ")}</p>
            )}

            <div className="flex flex-wrap gap-2">
              {active ? (
                <Button variant="outline" onClick={cancel} className="border-white/15 hover:bg-destructive/10 hover:text-destructive">
                  <X className="h-4 w-4 mr-1.5" /> Cancel deployment
                </Button>
              ) : (
                <>
                  <Button variant="outline" onClick={() => redeploy({ siteId: deployment!.siteId })} className="border-white/15 hover:bg-white/5">
                    <RefreshCw className="h-4 w-4 mr-1.5" /> Redeploy
                  </Button>
                  <Button variant="outline" onClick={() => { setView("deploy"); setSelectedRepo(null); setRepos(null); }} className="border-white/15 hover:bg-white/5">
                    <Plus className="h-4 w-4 mr-1.5" /> New deployment
                  </Button>
                  {(() => {
                    const site = sites?.find((s) => s.id === deployment!.siteId);
                    return site ? (
                      <Button
                        variant="outline"
                        onClick={() => { setSettingsSite(site); setView("site"); }}
                        className="border-white/15 hover:bg-white/5"
                      >
                        <Settings2 className="h-4 w-4 mr-1.5" /> Site settings
                      </Button>
                    ) : null;
                  })()}
                  <Button variant="ghost" onClick={() => setView("list")} className="text-muted-foreground">
                    Back to deployments
                  </Button>
                </>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (view === "deploy") {
    const filteredRepos = (repos ?? []).filter((r) =>
      !repoSearch.trim() ? true : r.fullName.toLowerCase().includes(repoSearch.trim().toLowerCase())
    );
    return (
      <div className="space-y-5 max-w-5xl">
        {/* Step 1 — connect */}
        <Card className="border-white/10 bg-[#101624]">
          <CardHeader className="pb-4">
            <CardTitle className="text-base flex items-center gap-2">
              <Github className="h-4 w-4 text-violet-400" /> 1 · Connect Git repository
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {gh?.connected ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-400/10 shrink-0">
                    <Github className="h-4 w-4 text-violet-300" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">
                      {gh.appInstalled
                        ? `Connected via GitHub App${gh.appAccount ? ` as ${gh.appAccount}` : ""}`
                        : `Connected${gh.ghUser ? ` as ${gh.ghUser}` : ""}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {gh.appInstalled
                        ? "Installed repositories are available — manage access on GitHub"
                        : gh.hasPrivateAccess
                          ? "Private + public repositories"
                          : "Public repositories only — add a token below for private repos"}
                    </p>
                  </div>
                </div>
                {gh.appInstalled ? (
                  <div className="flex items-center gap-2">
                    {gh.appSlug && (
                      <a
                        href={`https://github.com/apps/${gh.appSlug}/installations`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
                      >
                        Manage on GitHub
                      </a>
                    )}
                    <Button variant="outline" size="sm" onClick={detachApp} className="border-white/15 hover:bg-destructive/10 hover:text-destructive">
                      Remove
                    </Button>
                  </div>
                ) : (
                  <Button variant="outline" size="sm" onClick={disconnect} className="border-white/15 hover:bg-destructive/10 hover:text-destructive">
                    Disconnect
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {gh?.appConfigured && (
                  <Button
                    className="w-full bg-violet-500 hover:bg-violet-400 text-white border-0 font-semibold"
                    // Full-page navigation is required: /api/github/app/install 302s to github.com.
                    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                    onClick={() => { window.location.href = "/api/github/app/install"; }}
                  >
                    <Github className="h-4 w-4 mr-2" /> Install the NexoraEdge GitHub App — no token needed
                  </Button>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm text-muted-foreground">GitHub username <span className="text-xs">(public repos)</span></label>
                  <div className="flex gap-2">
                    <Input
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="e.g. torvalds"
                      className="bg-background/60 border-white/10"
                      aria-label="GitHub username"
                      onKeyDown={(e) => { if (e.key === "Enter" && username.trim()) connect(false); }}
                    />
                    <Button onClick={() => connect(false)} disabled={connecting || !username.trim()} variant="outline" className="border-white/15 hover:bg-white/5 shrink-0">
                      {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4 mr-1.5" />} Connect
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground/70">Your GitHub username — the name after github.com/ — not your email address. Anonymous lookups are rate-limited by GitHub, so a token below is the reliable path.</p>
                </div>
                <div className="space-y-2">
                  <label className="text-sm text-muted-foreground">Personal access token <span className="text-xs">(private repos · ghp_…)</span></label>
                  <div className="flex gap-2">
                    <Input
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      type="password"
                      placeholder="ghp_… (repo read access)"
                      className="bg-background/60 border-white/10"
                      aria-label="GitHub personal access token"
                      onKeyDown={(e) => { if (e.key === "Enter" && token.trim()) connect(true); }}
                    />
                    <Button onClick={() => connect(true)} disabled={connecting || !token.trim()} variant="outline" className="border-white/15 hover:bg-white/5 shrink-0">
                      {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4 mr-1.5" />} Connect
                    </Button>
                  </div>
                </div>
                <p className="sm:col-span-2 text-xs text-muted-foreground">
                  If a token is entered it is used automatically — even with the username Connect (5,000 requests/hour vs 60 for anonymous). Use a classic token with <span className="font-medium">repo + workflow + read:packages</span> scopes: NexoraEdge builds framework projects in your repository via GitHub Actions and container apps are pulled from GHCR. Tokens are stored on your account, used only for your repositories, and never shown again after saving.
                </p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Step 2 — pick repo */}
        {gh?.connected && (
          <Card className="border-white/10 bg-[#101624]">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-cyan-400" /> 2 · Select repository
              </CardTitle>
              <div className="relative w-56">
                <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={repoSearch} onChange={(e) => setRepoSearch(e.target.value)} placeholder="Filter repos…" className="h-9 pl-8 bg-background/60 border-white/10" />
              </div>
            </CardHeader>
            <CardContent>
              {!repos ? (
                <div className="space-y-2.5">
                  <Skeleton className="h-12 w-full bg-white/5" />
                  <Skeleton className="h-12 w-full bg-white/5" />
                  <Skeleton className="h-12 w-full bg-white/5" />
                </div>
              ) : reposError ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{reposError}</div>
              ) : filteredRepos.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No repositories found</p>
              ) : (
                <ul className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {filteredRepos.map((r) => (
                    <li key={r.fullName}>
                      <button
                        onClick={() => pickRepo(r)}
                        className={cn(
                          "w-full text-left rounded-xl border px-4 py-3 transition-colors cursor-pointer",
                          selectedRepo?.fullName === r.fullName
                            ? "border-violet-500/40 bg-violet-500/10"
                            : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]"
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium truncate">{r.fullName}</span>
                          <span className="flex items-center gap-2 text-xs text-muted-foreground shrink-0">
                            {r.isPrivate && <Badge variant="outline" className="text-[10px] px-1.5 py-0 bg-amber-400/10 text-amber-300 border-amber-400/25">Private</Badge>}
                            {r.language && (
                              <span className="inline-flex items-center gap-1">
                                <span className="h-2 w-2 rounded-full bg-violet-400" /> {r.language}
                              </span>
                            )}
                            <span>★ {r.stars}</span>
                          </span>
                        </div>
                        {r.description && <p className="mt-1 text-xs text-muted-foreground truncate">{r.description}</p>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}

        {/* Step 3 — configure + deploy */}
        {selectedRepo && (
          <Card className="border-white/10 bg-[#101624]">
            <CardHeader className="pb-4">
              <CardTitle className="text-base flex items-center gap-2">
                <Rocket className="h-4 w-4 text-violet-400" /> 3 · Configure &amp; deploy
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-2">
                  <label className="text-sm text-muted-foreground">Branch</label>
                  <Select value={branch} onValueChange={setBranch} disabled={branchesLoading}>
                    <SelectTrigger className="bg-background/60 border-white/10">
                      <SelectValue placeholder={branchesLoading ? "Loading…" : "Select branch"} />
                    </SelectTrigger>
                    <SelectContent>
                      {branches.map((b) => <SelectItem key={b} value={b}>{b}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <label className="text-sm text-muted-foreground">Project name / subdomain</label>
                  <Input
                    value={subdomain}
                    onChange={(e) => setSubdomain(e.target.value)}
                    placeholder="my-site"
                    className="bg-background/60 border-white/10"
                    aria-label="Subdomain"
                  />
                  <p className="text-xs text-muted-foreground">
                    Goes live at <span className="text-foreground">nexoraedge.digital/s/{subdomain || "…"}</span>
                  </p>
                </div>
              </div>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <Button
                  onClick={startDeploy}
                  disabled={deploying || !branch || !subdomain.trim()}
                  className="h-10 px-6 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0"
                >
                  {deploying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4 mr-1.5" />}
                  {deploying ? "Queueing…" : "Deploy"}
                </Button>
                <p className="text-xs text-muted-foreground">
                  Static sites deploy live instantly. Framework repos (Next.js, Laravel, WordPress…) need committed static output in <code>docs/</code>, <code>dist/</code> or <code>public/</code>.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        <div>
          <Button variant="ghost" onClick={() => setView("list")} className="text-muted-foreground">
            ← Back to deployments
          </Button>
        </div>
      </div>
    );
  }

  /* ---------- list view (default) ---------- */

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Deployments</h2>
        <Button
          onClick={() => { setView("deploy"); setSelectedRepo(null); }}
          className="bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 font-semibold"
        >
          <Plus className="h-4 w-4 mr-1.5" /> New deployment
        </Button>
      </div>

      <Card className="border-white/10 bg-[#101624]">
        <CardHeader className="pb-4">
          <CardTitle className="text-base flex items-center gap-2">
            <Terminal className="h-4 w-4 text-cyan-400" /> Recent deployments
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!deployments ? (
            <div className="space-y-3">
              <Skeleton className="h-14 w-full bg-white/5" />
              <Skeleton className="h-14 w-full bg-white/5" />
            </div>
          ) : deployments.length === 0 ? (
            <div className="py-10 text-center">
              <p className="font-medium">No deployments yet</p>
              <p className="mt-1.5 text-sm text-muted-foreground max-w-sm mx-auto">
                Connect a Git repository and ship your first site — it goes live on NexoraEdge in seconds.
              </p>
              <Button
                onClick={() => setView("deploy")}
                className="mt-5 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0 font-semibold"
              >
                <Rocket className="h-4 w-4 mr-1.5" /> Deploy your first site
              </Button>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {deployments.map((d) => (
                <li key={d.id} className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button onClick={() => openMonitor(d.id)} className="flex items-center gap-3 min-w-0 text-left cursor-pointer group">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-400/10 shrink-0">
                        <GitBranch className="h-4 w-4 text-violet-400" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate group-hover:text-foreground">
                          {d.owner}/{d.repo} <span className="text-muted-foreground font-normal">· {d.branch}</span>
                        </p>
                        <p className="text-xs text-muted-foreground truncate">
                          {d.commitSha ? <span className="font-mono">{d.commitSha.slice(0, 7)}</span> : "…"}
                          {d.commitMessage ? ` — ${d.commitMessage}` : ""}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-muted-foreground hidden sm:inline">{timeAgo(d.createdAt)} · {durationOf(d)}</span>
                      <StatusChip status={d.status} />
                      <Button size="icon" variant="outline" className="h-8 w-8 border-white/15 hover:bg-white/5" aria-label="View logs" onClick={() => openMonitor(d.id)}>
                        <Terminal className="h-3.5 w-3.5" />
                      </Button>
                      {d.url && (
                        <Button size="icon" variant="outline" className="h-8 w-8 border-white/15 hover:bg-white/5" aria-label="Open site" onClick={() => window.open(d.url!, "_blank")}>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="outline"
                        className="h-8 w-8 border-white/15 hover:bg-white/5"
                        aria-label="Redeploy"
                        disabled={busyId === d.siteId || ACTIVE_STATUSES.has(d.status)}
                        onClick={() => redeploy(d)}
                      >
                        <RefreshCw className={cn("h-3.5 w-3.5", busyId === d.siteId && "animate-spin")} />
                      </Button>
                    </div>
                  </div>
                  {d.status === "FAILED" && d.error && (
                    <p className="mt-2 text-xs text-rose-300/90 truncate">{d.error}</p>
                  )}
                  {d.status === "IMAGE_READY" && (
                    <p className="mt-2 text-xs text-violet-300/90 truncate">
                      Image ready — runtime provisioning coming soon
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="border-white/10 bg-[#101624]">
        <CardHeader className="pb-4">
          <CardTitle className="text-base flex items-center gap-2">
            <Globe2 className="h-4 w-4 text-cyan-400" /> My sites
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!sites ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full bg-white/5" />
              <Skeleton className="h-16 w-full bg-white/5" />
            </div>
          ) : sites.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Sites appear here after your first deployment.</p>
          ) : (
            <ul className="space-y-3">
              {sites.map((s) => (
                <li key={s.id} className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-400/10 shrink-0">
                        <Globe2 className="h-4 w-4 text-cyan-400" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{s.name}</p>
                        {s.status === "ACTIVE" || (s.status === "LIVE" && s.runtime === "CONTAINER") ? (
                          <a
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1"
                          >
                            nexoraedge.digital{s.url} <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {s.status === "BUILDING"
                              ? "Deploying…"
                              : s.status === "IMAGE_READY"
                                ? "Image ready — runtime provisioning coming soon"
                                : s.lastError ?? "Not live"}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {s.status === "ACTIVE" && (
                        <Badge variant="outline" className="bg-cyan-400/10 text-cyan-300 border-cyan-400/25">Live</Badge>
                      )}
                      {s.status === "BUILDING" && (
                        <Badge variant="outline" className="bg-amber-400/10 text-amber-300 border-amber-400/25">Building</Badge>
                      )}
                      {s.status === "IMAGE_READY" && (
                        <Badge variant="outline" className="bg-violet-400/10 text-violet-300 border-violet-400/25">Image ready</Badge>
                      )}
                      {s.status === "LIVE" && (
                        <Badge variant="outline" className="bg-emerald-400/10 text-emerald-300 border-emerald-400/25">Live</Badge>
                      )}
                      {s.runtime === "CONTAINER" && s.runtimeState === "RUNNING" && (
                        <Badge variant="outline" className="bg-emerald-400/10 text-emerald-300 border-emerald-400/25">Running</Badge>
                      )}
                      {s.runtime === "CONTAINER" && s.runtimeState === "STARTING" && (
                        <Badge variant="outline" className="bg-amber-400/10 text-amber-300 border-amber-400/25">Starting…</Badge>
                      )}
                      {s.runtime === "CONTAINER" && s.runtimeState === "STOPPED" && (
                        <Badge variant="outline" className="bg-white/5 text-slate-400 border-white/10">Stopped — $0</Badge>
                      )}
                      {s.status === "FAILED" && (
                        <Badge variant="outline" className="bg-rose-400/10 text-rose-300 border-rose-400/25">Failed</Badge>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 px-2.5 border-white/15 hover:bg-white/5"
                        aria-label={`Settings for ${s.name}`}
                        onClick={() => { setSettingsSite(s); setView("site"); }}
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                        Settings
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 px-2.5 border-white/15 hover:bg-white/5"
                        disabled={busyId === s.id}
                        onClick={() => redeploy({ siteId: s.id })}
                      >
                        <RefreshCw className={cn("h-3.5 w-3.5 mr-1", busyId === s.id && "animate-spin")} />
                        Redeploy
                      </Button>
                      {s.runtime === "CONTAINER" && (s.runtimeState === "RUNNING" || s.runtimeState === "STARTING") && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 px-2.5 border-white/15 hover:bg-white/5"
                          disabled={busyId === s.id}
                          aria-label={`Stop ${s.name}`}
                          onClick={() => runtimeControl(s, "stop")}
                        >
                          Stop
                        </Button>
                      )}
                      {s.runtime === "CONTAINER" && s.runtimeState === "STOPPED" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 px-2.5 border-white/15 hover:bg-white/5"
                          disabled={busyId === s.id}
                          aria-label={`Start ${s.name}`}
                          onClick={() => runtimeControl(s, "start")}
                        >
                          Start
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className={cn("h-8 px-2.5 border-white/15 hover:bg-destructive/10 hover:text-destructive")}
                        disabled={busyId === s.id}
                        onClick={() => removeSite(s)}
                        aria-label={`Delete ${s.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="truncate max-w-60">{s.repoUrl}</span>
                    <span>branch {s.branch}</span>
                    {s.fileCount > 0 && <span>{s.fileCount} files</span>}
                    {s.totalSize > 0 && <span>{formatBytes(s.totalSize)}</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
