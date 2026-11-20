import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getRuntimeEnv } from "@/lib/runtime-env";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export const dynamic = "force-dynamic";

// Bump on every deploy: lets us verify which build is actually live.
const BUILD_MARKER = "2026-11-20T14:30Z-domains-envvars";

/** Presence check only — never exposes the value. */
function bindingVisible(name: string): boolean {
  const value = getRuntimeEnv(name);
  return typeof value === "string" && value.length > 0;
}

export async function GET() {
  let database = "unavailable";
  try {
    const db = getDb();
    await db.user.count();
    database = "connected";
  } catch (error) {
    console.error("health check failed", error);
  }

  const bindings = {
    DB: false,
    ASSETS: false,
    AUTH_SECRET: bindingVisible("AUTH_SECRET"),
    RESEND_API_KEY: bindingVisible("RESEND_API_KEY"),
    RESEND_FROM_EMAIL: bindingVisible("RESEND_FROM_EMAIL"),
  };
  try {
    const env = getCloudflareContext().env as Record<string, unknown>;
    bindings.DB = Boolean(env.DB);
    bindings.ASSETS = Boolean(env.ASSETS);
  } catch {
    // No Cloudflare request context.
  }

  // process.env is populated by nodejs_compat_populate_process_env; captured
  // separately from the request context to tell the two paths apart.
  const processEnv = {
    AUTH_SECRET: Boolean(process.env.AUTH_SECRET),
    RESEND_API_KEY: Boolean(process.env.RESEND_API_KEY),
    RESEND_FROM_EMAIL: Boolean(process.env.RESEND_FROM_EMAIL),
  };

  const ok = database === "connected" && bindings.AUTH_SECRET;
  return NextResponse.json(
    { status: ok ? "ok" : "error", build: BUILD_MARKER, database, bindings, processEnv },
    { status: ok ? 200 : 503 }
  );
}
