import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

let lastCleanupAt = 0;

export function getClientAddress(headers: Headers): string {
  const forwarded = headers.get("x-vercel-forwarded-for") ?? headers.get("x-forwarded-for");
  const address = forwarded?.split(",")[0]?.trim() ?? headers.get("x-real-ip")?.trim();
  return address || "unknown";
}

/** Atomic, database-backed rate limiting shared across Vercel instances. */
export async function consumeRateLimit(
  db: PrismaClient,
  scope: string,
  identity: string,
  limit: number,
  windowMs: number
): Promise<boolean> {
  const digest = createHash("sha256").update(scope).update("\0").update(identity.toLowerCase()).digest("hex");
  const key = `${scope}:${digest}`;
  const rows = await db.$queryRaw<Array<{ count: number }>>`
    INSERT INTO "RateLimit" ("key", "count", "windowStartedAt", "updatedAt")
    VALUES (${key}, 1, NOW(), NOW())
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimit"."windowStartedAt" <= NOW() - (${windowMs} * INTERVAL '1 millisecond') THEN 1
        ELSE "RateLimit"."count" + 1
      END,
      "windowStartedAt" = CASE
        WHEN "RateLimit"."windowStartedAt" <= NOW() - (${windowMs} * INTERVAL '1 millisecond') THEN NOW()
        ELSE "RateLimit"."windowStartedAt"
      END,
      "updatedAt" = NOW()
    RETURNING "count"
  `;
  const allowed = Number(rows[0]?.count ?? 0) <= limit;

  // Opportunistic cleanup prevents old IP/email hashes accumulating forever.
  if (Date.now() - lastCleanupAt > 60 * 60 * 1000) {
    lastCleanupAt = Date.now();
    void db.rateLimit.deleteMany({
      where: { updatedAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
    }).catch(() => undefined);
  }
  return allowed;
}
