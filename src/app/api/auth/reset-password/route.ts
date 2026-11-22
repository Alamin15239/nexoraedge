import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { hashAuthEmailToken } from "@/lib/email";
import { consumeRateLimit, getClientAddress } from "@/lib/rate-limit";

const schema = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(8, "Password must be at least 8 characters").max(100),
});

export async function POST(req: NextRequest) {
  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid reset request." }, { status: 400 });
    const db = getDb();
    const tokenHash = hashAuthEmailToken(parsed.data.token);
    const ip = getClientAddress(req.headers);
    const [ipAllowed, tokenAllowed] = await Promise.all([
      consumeRateLimit(db, "password-reset-ip", ip, 30, 60 * 60 * 1000),
      consumeRateLimit(db, "password-reset-token", tokenHash, 5, 60 * 60 * 1000),
    ]);
    if (!ipAllowed || !tokenAllowed) {
      return NextResponse.json({ error: "Too many password reset attempts. Request a new link later." }, { status: 429, headers: { "Retry-After": "3600" } });
    }
    const record = await db.authToken.findUnique({ where: { tokenHash } });
    if (!record || record.purpose !== "PASSWORD_RESET") {
      return NextResponse.json({ error: "This reset link is invalid or expired. Request a new one." }, { status: 400 });
    }
    const completed = await db.$transaction(async (tx) => {
      const consumed = await tx.authToken.deleteMany({
        where: { id: record.id, purpose: "PASSWORD_RESET", expiresAt: { gt: new Date() } },
      });
      if (consumed.count !== 1) return false;
      await tx.user.update({
        where: { id: record.userId },
        data: { password: hashPassword(parsed.data.password), sessionVersion: { increment: 1 } },
      });
      await tx.authToken.deleteMany({ where: { userId: record.userId, purpose: "PASSWORD_RESET" } });
      return true;
    });
    if (!completed) {
      return NextResponse.json({ error: "This reset link is invalid or expired. Request a new one." }, { status: 400 });
    }
    return NextResponse.json({ reset: true, message: "Password updated. You can now sign in." });
  } catch (error) {
    console.error("password reset failed", error);
    return NextResponse.json({ error: "Could not reset your password. Please request a new link." }, { status: 500 });
  }
}
