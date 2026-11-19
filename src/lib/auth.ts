/* Server-side auth helpers: scrypt password hashing + HMAC-signed session tokens */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getDb } from "./db";

const SESSION_COOKIE = "nexora_session";
export { SESSION_COOKIE };
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function runtimeAuthSecret(): string | undefined {
  try {
    const { env } = getCloudflareContext();
    const secret = (env as { AUTH_SECRET?: string }).AUTH_SECRET;
    if (secret) return secret;
  } catch {
    // Outside a Cloudflare request context, use process.env for local Node.js.
  }
  return process.env.AUTH_SECRET;
}

export function isAuthConfigured(): boolean {
  return Boolean(runtimeAuthSecret());
}

function getSecret(): string {
  const secret = runtimeAuthSecret();
  if (!secret && process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET must be configured in the Cloudflare Worker");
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

export function createToken(userId: string): string {
  const payload = b64url(JSON.stringify({ uid: userId, exp: Date.now() + SESSION_MAX_AGE * 1000 }));
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token: string): string | null {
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
      exp: number;
    };
    if (!data.uid || !data.exp || data.exp < Date.now()) return null;
    return data.uid;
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

/** Reads the session cookie in a Route Handler / Server Context and resolves the user. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const uid = verifyToken(token);
  if (!uid) return null;
  const db = getDb();
  return db.user.findUnique({
    where: { id: uid },
    select: { id: true, email: true, name: true, role: true, createdAt: true },
  });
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
