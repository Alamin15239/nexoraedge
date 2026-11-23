import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { issueAuthEmailToken } from "@/lib/email";
import { consumeRateLimit, getClientAddress } from "@/lib/rate-limit";

const schema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(60),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters").max(100),
});

export async function POST(req: NextRequest) {
  let registrationEmail: string | undefined;
  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    const { name, email, password } = parsed.data;
    registrationEmail = email;
    const db = getDb();
    const ip = getClientAddress(req.headers);
    if (!(await consumeRateLimit(db, "register-ip", ip, 10, 60 * 60 * 1000))) {
      return NextResponse.json({ error: "Too many registration attempts. Please try again later." }, { status: 429, headers: { "Retry-After": "3600" } });
    }

    // Recover accounts left unverified by an earlier email-delivery failure.
    // Do not create a second account or reveal whether a verified account exists.
    const existing = await db.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, emailVerifiedAt: true },
    });
    if (existing) {
      if (!existing.emailVerifiedAt) {
        try {
          await issueAuthEmailToken(db, existing, "EMAIL_VERIFICATION", req.nextUrl.origin);
        } catch (error) {
          console.error("registration recovery verification email failed", error);
          return NextResponse.json({
            verificationRequired: true,
            code: "EMAIL_VERIFICATION_PENDING",
            error: "Your account already exists but is not verified. We could not send a new verification email yet. Please try Resend verification again shortly.",
          }, { status: 503 });
        }
        return NextResponse.json({
          verificationRequired: true,
          code: "EMAIL_VERIFICATION_PENDING",
          message: "Your account already exists and needs email verification. A new verification link has been sent.",
        }, { status: 200 });
      }
      return NextResponse.json({
        code: "ACCOUNT_EXISTS",
        error: "An account with this email already exists. Sign in or use Forgot password if needed.",
      }, { status: 409 });
    }

    const user = await db.user.create({
      data: { name, email, password: hashPassword(password), role: "CUSTOMER" },
      select: { id: true, email: true, name: true },
    });

    try {
      await issueAuthEmailToken(db, user, "EMAIL_VERIFICATION", req.nextUrl.origin);
    } catch (error) {
      console.error("registration verification email failed", error);
      return NextResponse.json({
        verificationRequired: true,
        code: "EMAIL_VERIFICATION_PENDING",
        error: "Your account was created, but the verification email could not be sent. Use Resend verification to try again.",
      }, { status: 503 });
    }

    return NextResponse.json({
      verificationRequired: true,
      message: "Account created. Check your inbox for the verification link.",
    }, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002" && registrationEmail) {
      // A concurrent signup may have created the same address after our pre-check.
      try {
        const db = getDb();
        const existing = await db.user.findUnique({
          where: { email: registrationEmail },
          select: { id: true, email: true, name: true, emailVerifiedAt: true },
        });
        if (existing && !existing.emailVerifiedAt) {
          await issueAuthEmailToken(db, existing, "EMAIL_VERIFICATION", req.nextUrl.origin);
          return NextResponse.json({
            verificationRequired: true,
            code: "EMAIL_VERIFICATION_PENDING",
            message: "Your account already exists and needs email verification. A new verification link has been sent.",
          }, { status: 200 });
        }
      } catch (recoveryError) {
        console.error("duplicate registration recovery failed", recoveryError);
        return NextResponse.json({
          verificationRequired: true,
          code: "EMAIL_VERIFICATION_PENDING",
          error: "An account already exists but may still need verification. Use Resend verification shortly.",
        }, { status: 503 });
      }
      return NextResponse.json({
        code: "ACCOUNT_EXISTS",
        error: "An account with this email already exists. Sign in or use Forgot password if needed.",
      }, { status: 409 });
    }
    console.error("register error", error);
    return NextResponse.json({ error: "Could not create account. Please try again." }, { status: 500 });
  }
}
