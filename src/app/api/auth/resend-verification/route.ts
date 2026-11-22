import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { issueAuthEmailToken, EmailDeliveryError } from "@/lib/email";
import { consumeRateLimit, getClientAddress } from "@/lib/rate-limit";

const schema = z.object({ email: z.string().trim().toLowerCase().email() });

export async function POST(req: NextRequest) {
  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    const db = getDb();
    const ip = getClientAddress(req.headers);
    const [ipAllowed, emailAllowed] = await Promise.all([
      consumeRateLimit(db, "verification-resend-ip", ip, 20, 60 * 60 * 1000),
      consumeRateLimit(db, "verification-resend-email", parsed.data.email, 5, 60 * 60 * 1000),
    ]);
    if (!ipAllowed || !emailAllowed) {
      return NextResponse.json({ message: "If the account needs verification, a new link has been sent." }, { status: 429, headers: { "Retry-After": "3600" } });
    }
    const user = await db.user.findUnique({ where: { email: parsed.data.email }, select: { id: true, email: true, name: true, emailVerifiedAt: true } });
    if (user && !user.emailVerifiedAt) {
      await issueAuthEmailToken(db, user, "EMAIL_VERIFICATION", req.nextUrl.origin);
    }
    return NextResponse.json({ message: "If the account needs verification, a new link has been sent." });
  } catch (error) {
    if (error instanceof Error && error.message === "EMAIL_RATE_LIMITED") {
      return NextResponse.json({ error: "Please wait one minute before requesting another verification email." }, { status: 429 });
    }
    console.error("resend verification failed", error);
    const detail = error instanceof EmailDeliveryError ? error.detail : undefined;
    return NextResponse.json(
      { error: "Could not send the verification email. Please try again later.", detail },
      { status: 503 }
    );
  }
}
