/* Server-side auth helpers: scrypt password hashing + HMAC-signed session tokens */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getDb } from "./db";
import { getRuntimeEnv } from "./runtime-env";

const SESSION_COOKIE = "nexora_session";
export { SESSION_COOKIE };
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

export function isAuthConfigured(): boolean {
  return Boolean(getRuntimeEnv("AUTH_SECRET"));
}

function getSecret(): string {
  const secret = getRuntimeEnv("AUTH_SECRET");
  if (!secret && process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET must be configured in the Cloudflare Worker runtime variables and secrets");
  }
  return secret || "nexora-local-development-secret";
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const test = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  if (test.length !== expected.length) return false;
  return timingSafeEqual(test, expected);
}

function b64url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function sign(payload: string): string {
  return createHmac("sha256", getSecret()).update(payload).digest("base64url");
}

export function createToken(userId: string, sessionVersion = 0): string {
  const payload = b64url(JSON.stringify({
    uid: userId,
    sv: sessionVersion,
    exp: Date.now() + SESSION_MAX_AGE * 1000,
  }));
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token: string): { userId: string; sessionVersion: number } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      uid: string;
      sv?: number;
      exp: number;
    };
    if (!data.uid || !data.exp || data.exp < Date.now()) return null;
    return { userId: data.uid, sessionVersion: data.sv ?? 0 };
  } catch {
    return null;
  }
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: Date;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = verifyToken(token);
  if (!session) return null;
  const db = getDb();
  const user = await db.user.findFirst({
    where: { id: session.userId, emailVerifiedAt: { not: null } },
    select: { id: true, email: true, name: true, role: true, createdAt: true, sessionVersion: true },
  });
  if (!user || user.sessionVersion !== session.sessionVersion) return null;
  const { sessionVersion: _sessionVersion, ...safeUser } = user;
  return safeUser;
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_MAX_AGE,
    secure: process.env.NODE_ENV === "production",
  };
}
