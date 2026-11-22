import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { createToken, SESSION_COOKIE, sessionCookieOptions, verifyPassword } from "@/lib/auth";
import { consumeRateLimit, getClientAddress } from "@/lib/rate-limit";

const schema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(1, "Password is required"),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    const { email, password } = parsed.data;
    const db = getDb();
    const ip = getClientAddress(req.headers);
    const [ipAllowed, emailAllowed] = await Promise.all([
      consumeRateLimit(db, "login-ip", ip, 60, 15 * 60 * 1000),
      consumeRateLimit(db, "login-email", email, 20, 15 * 60 * 1000),
    ]);
    if (!ipAllowed || !emailAllowed) {
      return NextResponse.json({ error: "Too many sign-in attempts. Please wait and try again." }, { status: 429, headers: { "Retry-After": "900" } });
    }
    const user = await db.user.findUnique({ where: { email } });
    if (!user || !verifyPassword(password, user.password)) {
      return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    }
    if (!user.emailVerifiedAt) {
      return NextResponse.json({
        code: "EMAIL_NOT_VERIFIED",
        error: "Verify your email address before signing in.",
      }, { status: 403 });
    }

    const res = NextResponse.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, createdAt: user.createdAt },
    });
    res.cookies.set(SESSION_COOKIE, createToken(user.id, user.sessionVersion), sessionCookieOptions());
    return res;
  } catch (error) {
    console.error("login error", error);
    return NextResponse.json({ error: "Could not sign in. Please try again." }, { status: 500 });
  }
}
