import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { issueAuthEmailToken } from "@/lib/email";

const schema = z.object({ email: z.string().trim().toLowerCase().email() });

export async function POST(req: NextRequest) {
  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    const db = getDb();
    const user = await db.user.findUnique({ where: { email: parsed.data.email }, select: { id: true, email: true, name: true } });
    if (user) {
      try {
        await issueAuthEmailToken(db, user, "PASSWORD_RESET", req.nextUrl.origin);
      } catch (error) {
        console.error("password reset email failed", error);
        // Keep the response indistinguishable from an unknown email.
      }
    }
    return NextResponse.json({ message: "If an account exists for that address, a password reset link has been sent." });
  } catch (error) {
    console.error("forgot password failed", error);
    return NextResponse.json({ error: "Could not process the request. Please try again later." }, { status: 500 });
  }
}
