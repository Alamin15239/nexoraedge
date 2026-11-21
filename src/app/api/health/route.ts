import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getRuntimeEnv } from "@/lib/runtime-env";

export const dynamic = "force-dynamic";

// Bump on every deploy: lets us verify which build is actually live.
const BUILD_MARKER = "2026-11-21T16:40Z-aws-ec2-migration";

/** Presence check only — never exposes the value. */
function envVisible(name: string): boolean {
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

  const env = {
    DATABASE_URL: envVisible("DATABASE_URL"),
    AUTH_SECRET: envVisible("AUTH_SECRET"),
    RESEND_API_KEY: envVisible("RESEND_API_KEY"),
    RESEND_FROM_EMAIL: envVisible("RESEND_FROM_EMAIL"),
    AWS_ACCESS_KEY_ID: envVisible("AWS_ACCESS_KEY_ID"),
    AWS_SECRET_ACCESS_KEY: envVisible("AWS_SECRET_ACCESS_KEY"),
    AWS_REGION: envVisible("AWS_REGION"),
    NEXORA_ECS_CLUSTER: envVisible("NEXORA_ECS_CLUSTER"),
    NEXORA_AWS_GATEWAY: envVisible("NEXORA_AWS_GATEWAY"),
  };

  const ok = database === "connected" && env.AUTH_SECRET;
  return NextResponse.json(
    { status: ok ? "ok" : "error", build: BUILD_MARKER, database, env },
    { status: ok ? 200 : 503 }
  );
}
