"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LogoMark } from "@/components/logo";
import { useApp } from "@/store/app";
import type { SafeUser } from "@/lib/types";

export function AuthDialog() {
  const { authOpen, authMode, closeAuth, setAuthMode, setUser } = useApp();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verificationPending, setVerificationPending] = useState(false);

  function reset() {
    setName(""); setEmail(""); setPassword("");
    setError(null); setDetail(null); setNotice(null); setVerificationPending(false);
  }

  async function resendVerification() {
    setBusy(true); setError(null); setDetail(null); setNotice(null);
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not send verification email.");
        setDetail(data.detail ?? null);
        return;
      }
      setNotice(data.message ?? "Check your inbox for a new verification link.");
    } catch { setError("Network error — please try again"); }
    finally { setBusy(false); }
  }

  async function submit(mode: "signin" | "signup") {
    setBusy(true); setError(null); setDetail(null); setNotice(null); setVerificationPending(false);
    try {
      const res = await fetch(`/api/auth/${mode === "signin" ? "login" : "register"}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "signin" ? { email, password } : { name, email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Something went wrong");
        setDetail(data.detail ?? null);
        if (data.code === "EMAIL_NOT_VERIFIED" || data.code === "ACCOUNT_EXISTS" || data.code === "EMAIL_VERIFICATION_PENDING") {
          setVerificationPending(true);
        }
        return;
      }
      if (mode === "signup" || data.verificationRequired) {
        setVerificationPending(true);
        setNotice(data.message ?? "Account created. Check your inbox for the verification link.");
        return;
      }
      setUser(data.user as SafeUser);
      closeAuth(); reset();
      toast.success(`Welcome back, ${data.user.name}`);
    } catch {
      setError("Network error — please try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={authOpen} onOpenChange={(open) => { if (!open) { closeAuth(); reset(); } }}>
      <DialogContent className="sm:max-w-md border-white/10 bg-[#0d1220]">
        <DialogHeader>
          <div className="flex items-center gap-2.5 mb-1">
            <LogoMark size={30} />
            <DialogTitle className="text-xl">{authMode === "signin" ? "Welcome back" : "Create your account"}</DialogTitle>
          </div>
          <DialogDescription>
            {authMode === "signin" ? "Sign in to manage your services, domains and invoices." : "One account for hosting, domains and billing — free to create."}
          </DialogDescription>
        </DialogHeader>
        <Tabs value={authMode} onValueChange={(v) => { setAuthMode(v as "signin" | "signup"); setError(null); setNotice(null); setVerificationPending(false); }}>
          <TabsList className="grid w-full grid-cols-2 bg-white/5">
            <TabsTrigger value="signin">Sign in</TabsTrigger>
            <TabsTrigger value="signup">Create account</TabsTrigger>
          </TabsList>
          <TabsContent value="signin">
            <form className="mt-2 space-y-4" onSubmit={(e) => { e.preventDefault(); submit("signin"); }}>
              <div className="space-y-1.5"><Label htmlFor="si-email">Email</Label><Input id="si-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className="border-white/10 bg-background/60" /></div>
              <div className="space-y-1.5"><Label htmlFor="si-pass">Password</Label><Input id="si-pass" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" className="border-white/10 bg-background/60" /></div>
              <div className="text-right"><Link href="/forgot-password" className="text-xs text-cyan-300 hover:underline">Forgot password?</Link></div>
              {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
              {detail && <p className="text-xs text-muted-foreground break-words" role="note">{detail}</p>}
              {notice && <p className="text-sm text-emerald-400" role="status">{notice}</p>}
              {verificationPending && <Button type="button" variant="outline" disabled={busy || !email} onClick={resendVerification} className="w-full">{busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Resend verification email</Button>}
              <Button type="submit" disabled={busy} className="w-full h-11 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0">
                {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Sign in
              </Button>
            </form>
          </TabsContent>
          <TabsContent value="signup">
            <form className="mt-2 space-y-4" onSubmit={(e) => { e.preventDefault(); submit("signup"); }}>
              <div className="space-y-1.5"><Label htmlFor="su-name">Full name</Label><Input id="su-name" required minLength={2} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Sara Ahmed" className="border-white/10 bg-background/60" /></div>
              <div className="space-y-1.5"><Label htmlFor="su-email">Email</Label><Input id="su-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className="border-white/10 bg-background/60" /></div>
              <div className="space-y-1.5"><Label htmlFor="su-pass">Password</Label><Input id="su-pass" type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" className="border-white/10 bg-background/60" /></div>
              {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
              {detail && <p className="text-xs text-muted-foreground break-words" role="note">{detail}</p>}
              {notice && <p className="text-sm text-emerald-400" role="status">{notice}</p>}
              {verificationPending && <Button type="button" variant="outline" disabled={busy || !email} onClick={resendVerification} className="w-full">Resend verification email</Button>}
              <Button type="submit" disabled={busy} className="w-full h-11 font-semibold bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white border-0">
                {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Create account
              </Button>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
