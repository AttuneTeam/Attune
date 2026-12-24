import { randomBytes, timingSafeEqual } from "node:crypto";
import { decryptText, encryptText } from "@/lib/fathom/encryption";

export const STATE_COOKIE = "github-oauth-state";
export const TOKEN_COOKIE = "github-user-token";
export const STATE_MAX_AGE = 60 * 60; // An organisation's install page can take a while.
export const TOKEN_MAX_AGE = 60 * 60;

export const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  // Lax, not strict: GitHub sends the browser back here from its own site.
  sameSite: "lax" as const,
  path: "/api/integrations/github",
  maxAge,
});

export const createState = () => randomBytes(32).toString("base64url");

/** Tied to the user, so a cookie left by one account is useless to the next. */
export function seal(value: string, userId: string, key: Buffer, maxAge: number): string {
  return encryptText(JSON.stringify({ value, userId, until: Date.now() + maxAge * 1000 }), key);
}

export function unseal(sealed: string | undefined, userId: string, key: Buffer): string | null {
  if (!sealed) return null;
  try {
    const data = JSON.parse(decryptText(sealed, key)) as {
      value: string;
      userId: string;
      until: number;
    };
    return data.userId === userId && data.until > Date.now() ? data.value : null;
  } catch {
    return null;
  }
}

export function sameState(expected: string | null, actual: string | null): boolean {
  if (!expected || !actual) return false;
  const [a, b] = [Buffer.from(expected), Buffer.from(actual)];
  return a.length === b.length && timingSafeEqual(a, b);
}
