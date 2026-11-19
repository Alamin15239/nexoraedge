import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = getDb();
    // Touch a real application table so this checks both the D1 binding and schema.
    await db.user.count();

    const authConfigured = Boolean(process.env.AUTH_SECRET);
    if (!authConfigured) {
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
