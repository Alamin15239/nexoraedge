"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function ResetPasswordPage() {
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get("token") ?? "");
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }),
      });
      const data = await response.json();
      setDone(response.ok); setMessage(data.message ?? data.error ?? "Could not reset password.");
    } catch { setMessage("Network error. Please try again."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-6"><section className="w-full max-w-md rounded-2xl border border-white/10 bg-card p-8"><h1 className="text-2xl font-bold mb-2">Choose a new password</h1><p className="text-muted-foreground mb-6">Use at least 8 characters.</p>{!token ? <p className="text-sm text-muted-foreground">Loading reset link…</p> : <form onSubmit={submit} className="space-y-4"><div className="space-y-2"><Label htmlFor="password">New password</Label><Input id="password" type="password" required minLength={8} maxLength={100} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></div>{message && <p className="text-sm text-muted-foreground" role="status">{message}</p>}<Button className="w-full" disabled={busy || done}>{busy ? "Updating…" : "Update password"}</Button></form>}{done && <p className="text-sm text-center mt-5"><Link className="underline" href="/">Return to sign in</Link></p>}</section></main>;
}
