"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function VerifyEmailPage() {
  const [message, setMessage] = useState("Verifying your email…");
  const [ok, setOk] = useState(false);

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token") ?? "";
    if (!token) { setMessage("This verification link is missing its token."); return; }
    let active = true;
    fetch("/api/auth/verify-email", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }).then(async (res) => {
      const data = await res.json();
      if (active) { setOk(res.ok); setMessage(data.message ?? data.error ?? "Verification failed."); }
    }).catch(() => { if (active) setMessage("Could not verify your email. Please try again."); });
    return () => { active = false; };
  }, []);

  return <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-6"><section className="w-full max-w-md rounded-2xl border border-white/10 bg-card p-8 text-center"><h1 className="text-2xl font-bold mb-3">{ok ? "Email verified" : "Email verification"}</h1><p className="text-muted-foreground mb-6">{message}</p><Button asChild className="w-full"><Link href="/">Return to NexoraEdge</Link></Button></section></main>;
}
