/*
 * Mrfqy ID: the only way into Mrfqy Terminal. A redirect login method that
 * core runs at /users/auth/mrfqy/start and /users/auth/mrfqy/callback.
 */

import { createHash, createPublicKey, randomBytes, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { registerLoginMethod, type LoginMethod } from "../auth/registry.js";
import { provideAuthPolicy } from "../auth/policy.js";
import { LoginMethodError } from "../auth/types.js";
import { authLogger } from "../utils/logger.js";
import {
  isSubBlocked,
  mrfqyApiBase,
  mrfqyIssuer,
  mrfqyMode,
  mrfqyPublicUrl,
  mrfqySettings,
} from "./config.js";
import { MRFQY_PROVIDER } from "./identity.js";
import { startInventorySync } from "./inventory.js";

export const MRFQY_METHOD_ID = "mrfqy";
const COOKIE = "mrfqy_login";
const TTL_MS = 10 * 60_000;

type Pending = { nonce: string; verifier: string; at: number; next?: string };

/** Only these paths may be returned to after sign in. */
export const MRFQY_NEXT_RE = /^\/users\/mrfqy\/open\?t=[A-Za-z0-9_-]{20,100}$/;
const pending = new Map<string, Pending>();

function sweep() {
  const now = Date.now();
  for (const [key, value] of pending) if (now - value.at > TTL_MS) pending.delete(key);
}

function redirectUri() {
  return `${mrfqyPublicUrl()}/users/auth/${MRFQY_METHOD_ID}/callback`;
}

/** Server-side calls go to the API directly; the issuer stays the public one. */
function serverUrl(path: string) {
  const issuerPath = new URL(mrfqyIssuer()).pathname.replace(/\/$/, "");
  return `${mrfqyApiBase()}${issuerPath}${path}`;
}

function fail(message: string, code: string, status = 403): never {
  const error = new LoginMethodError(message, status, code);
  Object.assign(error, { returnTo: `${mrfqyPublicUrl()}/` });
  throw error;
}

function readCookie(header: unknown, name: string): string | null {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

let jwksCache: { at: number; keys: Array<Record<string, unknown>> } | null = null;
async function signingKey(kid: string) {
  if (!jwksCache || Date.now() - jwksCache.at > 10 * 60_000 || !jwksCache.keys.some((k) => k.kid === kid)) {
    const res = await fetch(serverUrl("/jwks"), { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`jwks ${res.status}`);
    const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
    jwksCache = { at: Date.now(), keys: body.keys ?? [] };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === kid);
  if (!jwk) throw new Error("signing key not found");
  return createPublicKey({ key: jwk as never, format: "jwk" });
}

type CookieResponse = { cookie?: (name: string, value: string, options: object) => void };

/** Starts a sign in: remembers it for this browser and returns Mrfqy ID's URL. */
export function authorizeUrl(res: CookieResponse | undefined, next?: string): string {
  sweep();
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  pending.set(state, { nonce, verifier, at: Date.now(), next: next && MRFQY_NEXT_RE.test(next) ? next : undefined });
  res?.cookie?.(COOKIE, state, {
    httpOnly: true,
    secure: mrfqyPublicUrl().startsWith("https://"),
    sameSite: "lax",
    path: "/",
    maxAge: TTL_MS,
  });
  const url = new URL(`${mrfqyIssuer()}/authorize`);
  url.searchParams.set("client_id", process.env.MRFQY_OIDC_CLIENT_ID!);
  url.searchParams.set("redirect_uri", redirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

const mrfqyLoginMethod: LoginMethod = {
  id: MRFQY_METHOD_ID,
  pluginId: "core",
  labelKey: "auth.mrfqyId",
  kind: "redirect",
  external: true,
  describe: async () => [
    {
      id: MRFQY_METHOD_ID,
      label: "Continue with Mrfqy ID",
      enabled: mrfqyMode(),
      // The login page goes straight to Mrfqy ID: it's the only way in.
      autoStart: mrfqyMode(),
    },
  ],
  start: async (request) => {
    if (!mrfqyMode()) throw new LoginMethodError("Mrfqy ID isn't set up on this server", 503);
    const res = (request as { res?: CookieResponse }).res;
    return { redirectUrl: authorizeUrl(res) };
  },
  callback: async (request) => {
    if (!mrfqyMode()) fail("Mrfqy ID isn't set up on this server", "not_configured", 503);
    const query = request.query as Record<string, unknown>;
    if (typeof query.error === "string") fail("Sign-in was cancelled.", "cancelled", 400);
    const code = typeof query.code === "string" ? query.code : "";
    const state = typeof query.state === "string" ? query.state : "";
    const cookieState = readCookie((request.headers as Record<string, unknown>).cookie, COOKIE);
    const entry = state ? pending.get(state) : undefined;
    if (state) pending.delete(state);
    if (!code || !state || !entry || !cookieState || !same(cookieState, state) || Date.now() - entry.at > TTL_MS) {
      fail("Your sign-in expired. Please try again.", "invalid_state", 400);
    }

    let claims: jwt.JwtPayload;
    try {
      const tokenRes = await fetch(serverUrl("/token"), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri(),
          client_id: process.env.MRFQY_OIDC_CLIENT_ID!,
          client_secret: process.env.MRFQY_OIDC_CLIENT_SECRET!,
          code_verifier: entry!.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const tokens = (await tokenRes.json()) as { id_token?: string; error_description?: string };
      if (!tokenRes.ok || !tokens.id_token) throw new Error(tokens.error_description || `token ${tokenRes.status}`);
      const decoded = jwt.decode(tokens.id_token, { complete: true });
      if (!decoded || typeof decoded === "string" || !decoded.header.kid) throw new Error("bad id token");
      claims = jwt.verify(tokens.id_token, await signingKey(decoded.header.kid), {
        algorithms: ["RS256"],
        issuer: mrfqyIssuer(),
        audience: process.env.MRFQY_OIDC_CLIENT_ID!,
      }) as jwt.JwtPayload;
    } catch (error) {
      authLogger.warn("Mrfqy ID sign-in failed", {
        operation: "mrfqy_login",
        error: error instanceof Error ? error.message : String(error),
      });
      fail("We couldn't finish signing you in with Mrfqy ID. Please try again.", "mrfqy_failed", 400);
    }

    if (claims.nonce !== entry!.nonce) fail("Your sign-in expired. Please try again.", "nonce_mismatch", 400);
    if (!claims.sub || typeof claims.email !== "string") fail("Mrfqy ID didn't share your account details.", "missing_claims", 400);
    if (claims.email_verified !== true) {
      fail("Verify your email in your Mrfqy account, then sign in again.", "email_not_verified");
    }
    const settings = await mrfqySettings();
    if (!settings.enabled) fail("Mrfqy Terminal is paused for maintenance. Please try again later.", "paused", 503);
    if (await isSubBlocked(String(claims.sub))) fail("Your access to Mrfqy Terminal is suspended.", "blocked");

    const email = String(claims.email).toLowerCase();
    return {
      kind: "external",
      provider: MRFQY_PROVIDER,
      subject: String(claims.sub),
      email,
      // Usernames are emails, so two people can never end up with the same one.
      name: email,
      isAdmin: claims.mrfqy_admin === true,
      returnTo: `${mrfqyPublicUrl()}${entry!.next ?? "/"}`,
      rememberMe: false,
    };
  },
};

export function registerMrfqyLoginMethod(): () => void {
  const removeMethod = registerLoginMethod(mrfqyLoginMethod);
  if (!mrfqyMode()) return removeMethod;
  startInventorySync();
  // Sign-in sessions end after HQ's idle timeout and last at most 12 hours.
  const removePolicy = provideAuthPolicy("mrfqy", {
    evaluate: async () => {
      const settings = await mrfqySettings();
      return {
        allowRememberDevice: false,
        idleTimeoutSeconds: settings.idleTimeoutMinutes * 60,
        maxSessionSeconds: 12 * 3600,
      };
    },
  });
  return () => {
    removeMethod();
    removePolicy();
  };
}
