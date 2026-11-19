import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { isAuthConfigured } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = getDb();
    await db.user.count();

    if (!isAuthConfigured()) {
      return NextResponse.json(
        { status: "error", database: "connected", auth: "missing_AUTH_SECRET" },
        { status: 503 }
      );
    }

    return NextResponse.json({ status: "ok", database: "connected", auth: "configured" });
  } catch (error) {
    console.error("health check failed", error);
    return NextResponse.json(
      { status: "error", database: "unavailable" },
      { status: 503 }
    );
  }
}
