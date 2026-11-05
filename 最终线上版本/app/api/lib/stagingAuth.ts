import { timingSafeEqual } from "node:crypto";
import { parse, serialize } from "cookie";
import { SignJWT, jwtVerify } from "jose";
import { env } from "./env";

export const STAGING_AUTH_COOKIE = "tz_staging_session";
const MAX_AGE = 7 * 24 * 60 * 60;

function secretBytes() {
  return new TextEncoder().encode(env.appSecret || "dev-enroll-secret");
}

export function stagingAuthEnabled() {
  return process.env.TZ_ENV?.trim().toLowerCase() === "staging";
}

export function stagingAuthConfigured() {
  return Boolean(process.env.STAGING_USERNAME && process.env.STAGING_PASSWORD);
}

function safeEqual(input: string, expected: string) {
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function stagingCredentialsMatch(username: string, password: string) {
  const expectedUser = process.env.STAGING_USERNAME ?? "";
  const expectedPassword = process.env.STAGING_PASSWORD ?? "";
  return Boolean(expectedUser && expectedPassword)
    && safeEqual(username, expectedUser)
    && safeEqual(password, expectedPassword);
}

export async function signStagingSession(username: string) {
  return new SignJWT({ role: "staging-reviewer" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(username)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secretBytes());
}

export async function stagingUserFromRequest(req: Request): Promise<string | null> {
  const token = parse(req.headers.get("cookie") ?? "")[STAGING_AUTH_COOKIE];
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretBytes());
    if (payload.role !== "staging-reviewer" || !payload.sub) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

export function stagingCookieHeader(token: string) {
  return serialize(STAGING_AUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
    secure: env.isProduction,
  });
}

export function clearStagingCookieHeader() {
  return serialize(STAGING_AUTH_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    secure: env.isProduction,
  });
}
