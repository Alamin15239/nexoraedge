import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { hashAuthEmailToken } from "@/lib/email";

const schema = z.object({ token: z.string().min(20).max(200) });

export async function POST(req: NextRequest) {
  try {
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "This verification link is invalid or expired." }, { status: 400 });
    const db = getDb();
    const tokenHash = hashAuthEmailToken(parsed.data.token);
    const record = await db.authToken.findUnique({ where: { tokenHash } });
    if (!record || record.purpose !== "EMAIL_VERIFICATION") {
      return NextResponse.json({ error: "This verification link is invalid or expired." }, { status: 400 });
    }
    const verified = await db.$transaction(async (tx) => {
      const consumed = await tx.authToken.deleteMany({
        where: { id: record.id, purpose: "EMAIL_VERIFICATION", expiresAt: { gt: new Date() } },
      });
      if (consumed.count !== 1) return false;
      await tx.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } });
      await tx.authToken.deleteMany({ where: { userId: record.userId, purpose: "EMAIL_VERIFICATION" } });
      return true;
    });
    if (!verified) {
      return NextResponse.json({ error: "This verification link is invalid or expired." }, { status: 400 });
    }
    return NextResponse.json({ verified: true, message: "Your email is verified. You can now sign in." });
  } catch (error) {
    console.error("email verification failed", error);
    return NextResponse.json({ error: "Could not verify your email. Please request a new link." }, { status: 500 });
  }
}
