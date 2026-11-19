import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getRuntimeEnv } from "./runtime-env";

export type AuthEmailPurpose = "EMAIL_VERIFICATION" | "PASSWORD_RESET";

/** Delivery failure carrying the actionable upstream reason for the UI. */
export class EmailDeliveryError extends Error {
  detail: string;
  constructor(detail: string) {
    super("Email delivery failed");
    this.name = "EmailDeliveryError";
    this.detail = detail;
  }
}

function requiredEnv(name: string): string {
  const value = getRuntimeEnv(name)?.trim();
  if (!value) {
    if (name === "RESEND_FROM_EMAIL") {
      throw new EmailDeliveryError(
        'The RESEND_FROM_EMAIL variable is not set in Cloudflare (Worker → Settings → Variables and Secrets). Add it as "NexoraEdge <noreply@nexoraedge.digital>" (the domain must be verified in Resend first).'
      );
    }
    if (name === "RESEND_API_KEY") {
      throw new EmailDeliveryError(
        "The RESEND_API_KEY secret is not set in Cloudflare (Worker → Settings → Variables and Secrets). Add the key from resend.com/api-keys, then redeploy."
      );
    }
    throw new EmailDeliveryError(`${name} is not configured`);
  }
  return value;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);
}

export async function sendResendEmail(input: {
  to: string;
  subject: string;
  html: string;
}): Promise<void> {
  const apiKey = requiredEnv("RESEND_API_KEY");
  const from = requiredEnv("RESEND_FROM_EMAIL");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to: [input.to], subject: input.subject, html: input.html }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error("Resend email request failed", response.status, body.slice(0, 500));

    let upstream = body.slice(0, 300) || `Resend API responded ${response.status}`;
    try {
      const parsed = JSON.parse(body) as { message?: string; name?: string };
      if (parsed?.message) upstream = parsed.message;
    } catch {
      /* keep raw text */
    }

    if (response.status === 401 || /api[_ ]?key/i.test(upstream)) {
      upstream = `Resend rejected the API key (401). Check that RESEND_API_KEY in Cloudflare is the current key from resend.com/api-keys. (${upstream})`;
    } else if (
      response.status === 403 ||
      /only send testing emails|restricted/i.test(upstream)
    ) {
      upstream =
        "Resend can only send testing emails to your own account address until the sending domain is verified. Verify nexoraedge.digital in Resend (Domains → add → copy the DNS records into Cloudflare → Verify), make sure RESEND_FROM_EMAIL uses @nexoraedge.digital, and redeploy.";
    }

    throw new EmailDeliveryError(upstream);
  }
}

export async function issueAuthEmailToken(
  db: PrismaClient,
  user: { id: string; email: string; name: string },
  purpose: AuthEmailPurpose,
  origin: string,
): Promise<void> {
  const recentToken = await db.authToken.findFirst({
    where: { userId: user.id, purpose },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (recentToken && Date.now() - recentToken.createdAt.getTime() < 60_000) {
    throw new Error("EMAIL_RATE_LIMITED");
  }

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + (purpose === "EMAIL_VERIFICATION" ? 24 : 1) * 60 * 60 * 1000);
  await db.authToken.deleteMany({ where: { userId: user.id, purpose } });
  await db.authToken.create({ data: { userId: user.id, tokenHash, purpose, expiresAt } });

  const isVerification = purpose === "EMAIL_VERIFICATION";
  const action = isVerification ? "verify-email" : "reset-password";
  const url = new URL(`/${action}?token=${encodeURIComponent(rawToken)}`, origin).toString();
  const firstName = escapeHtml(user.name);
  const heading = isVerification ? "Verify your email address" : "Reset your NexoraEdge password";
  const message = isVerification
    ? "Confirm your email address to activate your NexoraEdge account."
    : "We received a request to reset your password. This link expires in one hour.";
  const button = isVerification ? "Verify email address" : "Reset password";
  const subject = isVerification ? "Verify your NexoraEdge email" : "Reset your NexoraEdge password";

  try {
    await sendResendEmail({
      to: user.email,
      subject,
      html: `<!doctype html><html><body style="margin:0;background:#090d18;color:#e8edf8;font-family:Arial,sans-serif;padding:32px"><div style="max-width:560px;margin:auto;background:#111827;border:1px solid #263247;border-radius:16px;padding:32px"><h1 style="font-size:24px">${heading}</h1><p>Hello ${firstName},</p><p style="line-height:1.6;color:#cbd5e1">${message}</p><p style="margin:28px 0"><a href="${url}" style="display:inline-block;background:#6d5dfc;color:white;text-decoration:none;padding:14px 22px;border-radius:9px;font-weight:bold">${button}</a></p><p style="font-size:13px;color:#94a3b8">If the button does not work, copy this link into your browser:<br><a href="${url}" style="color:#9aa7ff;word-break:break-all">${url}</a></p><p style="font-size:12px;color:#64748b">If you did not request this, you can ignore this email.</p></div></body></html>`,
    });
  } catch (error) {
    await db.authToken.deleteMany({ where: { tokenHash } });
    throw error;
  }
}

export function hashAuthEmailToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
