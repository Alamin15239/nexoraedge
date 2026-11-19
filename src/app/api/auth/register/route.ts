import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { createToken, hashPassword, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth";

const schema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(60),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters").max(100),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid input" },
        { status: 400 }
      );
    }
    const { name, email, password } = parsed.data;
    const db = getDb();

    const user = await db.user.create({
      data: { name, email, password: hashPassword(password), role: "CUSTOMER" },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });

    const res = NextResponse.json({ user }, { status: 201 });
    res.cookies.set(SESSION_COOKIE, createToken(user.id), sessionCookieOptions());
    return res;
  } catch (e) {
    // The unique index is the race-safe duplicate-email guard.
    if (e && typeof e === "object" && "code" in e && e.code === "P2002") {
      return NextResponse.json({ error: "An account with this email already exists" }, { status: 409 });
    }
    console.error("register error", e);
    return NextResponse.json({ error: "Could not create account. Please try again." }, { status: 500 });
  }
}
