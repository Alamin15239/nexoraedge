"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { RefreshCw, Server, Rocket, ExternalLink, ShieldCheck, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

type Site = {
  id: string; name: string; subdomain: string; status: string; hostingProvider: string;
  providerProjectId: string | null; providerProjectName: string | null;
  fileCount: number; totalSize: number; updatedAt: string;
  user: { email: string; name: string };
  domains: Array<{ domain: string; status: string }>;
  deployments: Array<{ id: string; status: string; providerStatus: string | null; providerDeploymentUrl: string | null; providerDeploymentId: string | null; providerTarget: string | null; hostingProvider: string; createdAt: string }>;
};
type Inventory = { sites: Site[]; provisioningEnabled: boolean; customerHostingEnabled: boolean };
type PreviewResult = { deploymentId: string; previewUrl: string; providerStatus: string; previewHealthy: boolean; readyToActivate: boolean; reasons: string[]; trafficChanged: false; instructions: string };
type ActivationResult = { readyToActivate: boolean; reasons: string[]; requiresSeparateExplicitApproval: true; trafficChanged: false; dnsChanged: false };
type RollbackResult = { status: string; rollbackCompleted: false; trafficChangeConfirmed: false; message: string };
type RollbackVerificationResult = { status: string; rollbackCompleted: boolean; trafficChangeConfirmed: boolean; productionAlias?: string; healthCheck: { healthy: boolean; status: number | null }; message: string };

export function HostingOperations() {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, PreviewResult>>({});
  const [domains, setDomains] = useState<Record<string, string>>({});
  const [domainResults, setDomainResults] = useState<Record<string, { title: string; data: unknown }>>({});
  const [activationResults, setActivationResults] = useState<Record<string, ActivationResult>>({});
  const [rollbackTargets, setRollbackTargets] = useState<Record<string, string>>({});
  const [rollbackResults, setRollbackResults] = useState<Record<string, RollbackResult>>({});
  const [rollbackVerificationResults, setRollbackVerificationResults] = useState<Record<string, RollbackVerificationResult>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/hosting/sites", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not load hosting inventory");
      setInventory(data);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load hosting inventory");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function post(path: string, body: Record<string, string | boolean>) {
    const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Hosting operation failed");
    return data;
  }

  async function run(site: Site, operation: "provision" | "preview" | "domain" | "verify-domain" | "activation-readiness") {
    const key = site.id + ":" + operation;
    setBusy(key);
    try {
      if (operation === "provision") {
        await post("/api/admin/hosting/projects", { siteId: site.id });
        toast.success("Provider project prepared. Nexora remains the active host.");
        await refresh();
      } else if (operation === "preview") {
        const result = await post("/api/admin/hosting/preview", { siteId: site.id }) as PreviewResult;
        setPreviews((old) => ({ ...old, [site.id]: result }));
        setActivationResults((old) => { const next = { ...old }; delete next[site.id]; return next; });
        toast.success(result.previewHealthy ? "Preview health check passed." : "Preview created; health check is not ready yet.");
        await refresh();
      } else if (operation === "domain") {
        const domain = (domains[site.id] ?? "").trim();
        if (!domain) throw new Error("Enter a custom domain first.");
        const result = await post("/api/admin/hosting/domains", { siteId: site.id, domain });
        setDomainResults((old) => ({ ...old, [site.id]: { title: "Provider domain attachment", data: result } }));
        setActivationResults((old) => { const next = { ...old }; delete next[site.id]; return next; });
        toast.success("Domain attached. Review DNS instructions before making any DNS changes.");
        await refresh();
      } else if (operation === "verify-domain") {
        const domain = (domains[site.id] ?? "").trim();
        if (!domain) throw new Error("Enter a custom domain first.");
        const result = await post("/api/admin/hosting/domains/verify", { siteId: site.id, domain });
        setDomainResults((old) => ({ ...old, [site.id]: { title: "Domain readiness check", data: result } }));
        setActivationResults((old) => { const next = { ...old }; delete next[site.id]; return next; });
        toast.success(result.readyToActivate ? "Domain checks passed. Activation still requires separate approval." : "Domain readiness check completed; review the blockers.");
        await refresh();
      } else {
        const preview = previews[site.id];
        const domain = (domains[site.id] ?? "").trim();
        if (!preview?.deploymentId) throw new Error("Create and health-check a preview first.");
        if (!domain) throw new Error("Enter the verified custom domain first.");
        const result = await post("/api/admin/hosting/activation-readiness", {
          siteId: site.id, deploymentId: preview.deploymentId, domain,
        }) as ActivationResult;
        setActivationResults((old) => ({ ...old, [site.id]: result }));
        toast.success(result.readyToActivate ? "Final checks passed. Separate explicit approval is still required." : "Activation remains blocked; review the final-check blockers.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Hosting operation failed");
    } finally { setBusy(null); }
  }


  async function requestRollback(site: Site) {
    const deploymentId = rollbackTargets[site.id];
    const target = site.deployments.find((item) => item.id === deploymentId);
    if (!target) { toast.error("Choose an eligible previous production release."); return; }
    const confirmed = window.confirm(`Roll back ${site.name} to the selected production release? This changes live production routing if the provider accepts the request.`);
    if (!confirmed) return;
    setBusy(site.id + ":rollback");
    try {
      const result = await post("/api/admin/hosting/rollback", { siteId: site.id, deploymentId, confirm: true }) as RollbackResult;
      setRollbackResults((old) => ({ ...old, [site.id]: result }));
      toast.success("Rollback request accepted. Verify production health before declaring recovery complete.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Rollback request failed");
    } finally { setBusy(null); }
  }

  async function verifyRollback(site: Site) {
    const deploymentId = rollbackTargets[site.id];
    if (!deploymentId) { toast.error("Select the production release to verify."); return; }
    setBusy(site.id + ":rollback-verify");
    try {
      const result = await post("/api/admin/hosting/rollback/verify", { siteId: site.id, deploymentId }) as RollbackVerificationResult;
      setRollbackVerificationResults((old) => ({ ...old, [site.id]: result }));
      if (result.rollbackCompleted) {
        toast.success("Rollback verified. Production alias is healthy and the site is ACTIVE.");
        await refresh();
      } else {
        toast.message("Rollback is not verified yet. Nexora has not marked the site healthy.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Rollback verification failed");
    } finally { setBusy(null); }
  }

  return (
    <Card className="border-white/10 bg-[#101624]">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <CardTitle className="text-base flex items-center gap-2"><Server className="h-4 w-4" /> Hosting operations</CardTitle>
          <p className="text-xs text-muted-foreground mt-1">Prepare provider projects and test previews without changing customer traffic.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading}><RefreshCw className="h-4 w-4 mr-1.5" /> Refresh</Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2 text-xs">
          <Badge variant="outline">Project provisioning: {inventory?.provisioningEnabled ? "Enabled" : "Disabled"}</Badge>
          <Badge variant="outline">Customer hosting: {inventory?.customerHostingEnabled ? "Enabled" : "Disabled"}</Badge>
          <span className="text-muted-foreground self-center">Inventory limited to latest 100 sites.</span>
        </div>
        {loading && <p className="text-sm text-muted-foreground">Loading hosting inventory…</p>}
        {!loading && !inventory?.sites.length && <p className="text-sm text-muted-foreground">No sites found.</p>}
        {inventory?.sites.map((site) => {
          const latest = site.deployments[0];
          const preview = previews[site.id];
          return (
            <div key={site.id} className="rounded-xl border border-white/10 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold">{site.name}</p>
                  <p className="text-xs text-muted-foreground">{site.subdomain} · {site.user.email}</p>
                  <p className="text-xs text-muted-foreground mt-1">{site.fileCount} files · {(site.totalSize / 1024 / 1024).toFixed(2)} MB · {site.status}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline">{site.hostingProvider}</Badge>
                  <Badge variant={site.providerProjectId ? "secondary" : "outline"}>{site.providerProjectId ? "Project ready" : "No provider project"}</Badge>
                </div>
              </div>
              {site.providerProjectId && <p className="text-xs text-muted-foreground break-all">Vercel project: {site.providerProjectName ?? site.providerProjectId} ({site.providerProjectId})</p>}
              {site.domains.length > 0 && <p className="text-xs text-muted-foreground">Domains: {site.domains.map((d) => d.domain + " (" + d.status + ")").join(", ")}</p>}
              {latest && <p className="text-xs text-muted-foreground">Latest provider deployment: {latest.status} {latest.providerStatus ? "· " + latest.providerStatus : ""}</p>}
              <div className="flex flex-wrap gap-2">
                {!site.providerProjectId && <Button size="sm" variant="outline" disabled={!inventory.provisioningEnabled || busy !== null} onClick={() => void run(site, "provision")}> <Server className="h-3.5 w-3.5 mr-1.5" /> Provision project</Button>}
                {site.providerProjectId && site.hostingProvider === "nexora-static" && <Button size="sm" variant="outline" disabled={!inventory.provisioningEnabled || busy !== null} onClick={() => void run(site, "preview")}><Rocket className="h-3.5 w-3.5 mr-1.5" /> Create / check preview</Button>}
                {site.providerProjectId && <div className="flex gap-2 min-w-[260px]">
                  <Input className="h-9 text-xs" placeholder="customer-domain.com" value={domains[site.id] ?? ""} onChange={(e) => {
                    const value = e.target.value;
                    setDomains((old) => ({ ...old, [site.id]: value }));
                    setActivationResults((old) => { const next = { ...old }; delete next[site.id]; return next; });
                  }} />
                  <Button size="sm" variant="outline" disabled={!inventory.provisioningEnabled || busy !== null} onClick={() => void run(site, "domain")}>Attach domain</Button>
                  <Button size="sm" variant="outline" disabled={!inventory.provisioningEnabled || busy !== null} onClick={() => void run(site, "verify-domain")}>Check readiness</Button>
                </div>}
              </div>
              {site.hostingProvider === "vercel" && site.providerProjectId && site.status !== "SUSPENDED" && site.deployments.some((item) => item.hostingProvider === "vercel" && item.status === "SUCCESS" && item.providerTarget === "production" && item.providerDeploymentId && item.id !== site.deployments.find((candidate) => candidate.hostingProvider === "vercel" && candidate.status === "SUCCESS" && candidate.providerTarget === "production" && candidate.providerDeploymentId)?.id) && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/20 p-3">
                <span className="text-xs font-medium">Manual production recovery</span>
                <select className="h-9 min-w-[220px] rounded-md border border-white/10 bg-[#101624] px-2 text-xs" value={rollbackTargets[site.id] ?? ""} onChange={(event) => setRollbackTargets((old) => ({ ...old, [site.id]: event.target.value }))}>
                  <option value="">Select previous production release</option>
                  {site.deployments.filter((item) => item.hostingProvider === "vercel" && item.status === "SUCCESS" && item.providerTarget === "production" && item.providerDeploymentId && item.id !== site.deployments.find((candidate) => candidate.hostingProvider === "vercel" && candidate.status === "SUCCESS" && candidate.providerTarget === "production" && candidate.providerDeploymentId)?.id).map((item) => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} · {item.providerDeploymentId}</option>)}
                </select>
                <Button size="sm" variant="destructive" disabled={!inventory.customerHostingEnabled || !rollbackTargets[site.id] || busy !== null} onClick={() => void requestRollback(site)}>Request rollback</Button>
                <Button size="sm" variant="outline" disabled={!inventory.customerHostingEnabled || !rollbackTargets[site.id] || busy !== null} onClick={() => void verifyRollback(site)}>Verify completion</Button>
                <p className="w-full text-[11px] text-muted-foreground">Requires customer hosting to be enabled. The request can affect live traffic; completion and health must be checked separately.</p>
                {rollbackResults[site.id] && <p className="w-full text-xs text-amber-300">{rollbackResults[site.id].status}: {rollbackResults[site.id].message}</p>}
                {rollbackVerificationResults[site.id] && <p className="w-full text-xs text-muted-foreground">{rollbackVerificationResults[site.id].status}: {rollbackVerificationResults[site.id].message}{rollbackVerificationResults[site.id].healthCheck.status ? " (HTTP " + rollbackVerificationResults[site.id].healthCheck.status + ")" : ""}</p>}
              </div>}
              {domainResults[site.id] && <div className="rounded-lg bg-white/[0.03] p-3 space-y-2">
                <p className="text-sm font-medium">{domainResults[site.id].title}</p>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-[11px] text-muted-foreground">{JSON.stringify(domainResults[site.id].data, null, 2)}</pre>
                <p className="text-[11px] text-muted-foreground">Readiness checks are informational only. No DNS records, hosting provider, or customer traffic were changed.</p>
              </div>}
              {preview && <div className="rounded-lg bg-white/[0.03] p-3 space-y-2">
                <div className="flex items-center gap-2 text-sm">{preview.previewHealthy ? <ShieldCheck className="h-4 w-4 text-emerald-400" /> : <AlertTriangle className="h-4 w-4 text-amber-400" />} Preview {preview.previewHealthy ? "healthy" : "not healthy yet"} · {preview.providerStatus}</div>
                <a className="text-xs underline break-all inline-flex items-center gap-1" href={preview.previewUrl} target="_blank" rel="noreferrer">Open preview <ExternalLink className="h-3 w-3" /></a>
                <p className="text-xs font-medium">Activation readiness: {preview.readyToActivate ? "Ready for separate approval" : "Blocked"}</p>
                {preview.reasons.map((reason, index) => <p key={index} className="text-xs text-muted-foreground">• {reason}</p>)}
                <p className="text-[11px] text-muted-foreground">No production promotion, DNS update, or customer traffic change was performed.</p>
                {domains[site.id]?.trim() && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run(site, "activation-readiness")}>Recheck activation readiness</Button>}
                {activationResults[site.id] && <div className="rounded-md border border-white/10 p-3 space-y-1">
                  <p className="text-xs font-medium">Final activation gate: {activationResults[site.id].readyToActivate ? "Passed — explicit approval still required" : "Blocked"}</p>
                  {activationResults[site.id].reasons.map((reason, index) => <p key={index} className="text-xs text-muted-foreground">• {reason}</p>)}
                  <p className="text-[11px] text-muted-foreground">Read-only check. No DNS, provider assignment, production deployment, or customer traffic was changed.</p>
                </div>}
              </div>}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
