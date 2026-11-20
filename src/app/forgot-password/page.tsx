"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage(""); setDetail("");
    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }),
      });
      const data = await response.json();
      setMessage(data.message ?? data.error ?? "Request could not be processed.");
      setDetail(data.detail ?? "");
    } catch { setMessage("Network error. Please try again."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-6"><section className="w-full max-w-md rounded-2xl border border-white/10 bg-card p-8"><h1 className="text-2xl font-bold mb-2">Forgot password?</h1><p className="text-muted-foreground mb-6">Enter your account email and we’ll send a reset link if an account exists.</p><form onSubmit={submit} className="space-y-4"><div className="space-y-2"><Label htmlFor="email">Email</Label><Input id="email" type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} /></div>{message && <p className="text-sm text-muted-foreground" role="status">{message}</p>}{detail && <p className="text-xs text-amber-400 break-words" role="note">{detail}</p>}<Button className="w-full" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</Button></form><p className="text-sm text-center mt-5"><Link className="underline" href="/">Back to NexoraEdge</Link></p></section></main>;
}
