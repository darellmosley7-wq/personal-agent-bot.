import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const COOKIE = "pab_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

export function normalizePasscode(value: string | undefined): string {
  return (value ?? "").trim();
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function passcodeMatches(input: string, secret: string): boolean {
  return safeEqual(input, secret);
}

export function issueSession(secret: string): string {
  const exp = Date.now() + MAX_AGE_SECONDS * 1000;
  const nonce = randomBytes(16).toString("base64url");
  const payload = `${exp}.${nonce}`;
  const mac = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

export function sessionValid(token: string | null, secret: string): boolean {
  if (!secret || !token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  if (!safeEqual(mac, expected)) return false;
  const exp = Number(payload.split(".")[0]);
  return Number.isFinite(exp) && exp > Date.now();
}

export function readSessionCookie(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    if (trimmed.slice(0, eq) !== COOKIE) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export function sessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${COOKIE}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    `Max-Age=${MAX_AGE_SECONDS}`,
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  const parts = [`${COOKIE}=`, "HttpOnly", "Path=/", "Max-Age=0", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function requestIsSecure(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]?.trim() === "https";
  return new URL(request.url).protocol === "https:";
}

type Attempt = { count: number; resetAt: number };

export function createLoginLimiter() {
  const attempts = new Map<string, Attempt>();
  return {
    allowed(ip: string): { ok: true } | { ok: false } {
      const now = Date.now();
      const row = attempts.get(ip);
      if (!row || row.resetAt <= now) return { ok: true };
      if (row.count >= MAX_FAILURES) return { ok: false };
      return { ok: true };
    },
    failure(ip: string): void {
      const now = Date.now();
      const row = attempts.get(ip);
      if (!row || row.resetAt <= now) {
        attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
        return;
      }
      row.count += 1;
    },
    clear(ip: string): void {
      attempts.delete(ip);
    },
  };
}
