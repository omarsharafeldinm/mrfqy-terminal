/*
 * One-click open from the Mrfqy dashboard: /users/mrfqy/open?t=<ticket>.
 * Signs the person in with Mrfqy ID when needed, trades the ticket for their
 * server's connection details, saves or refreshes that host, and opens it.
 */

import type { Express, Request, Response } from "express";
import { AuthManager } from "../utils/auth-manager.js";
import { createCurrentHostRepository } from "../database/repositories/factory.js";
import { parseKeyForStorage } from "../hosts/stored-ssh-key.js";
import { authLogger } from "../utils/logger.js";
import { clientAuthHeader, mrfqyApiBase, mrfqyMode, mrfqyPublicUrl, reportEvent } from "./config.js";
import { mrfqySubForUser } from "./identity.js";
import { authorizeUrl, MRFQY_NEXT_RE } from "./login.js";

export const MRFQY_OPEN_COOKIE = "mrfqy_open";
const DASHBOARD = "https://my.mrfqy.com/cloud";

type Opened = { serverId: string; name: string; hostname: string; host: string; port: number; username: string; privateKey: string };

function page(res: Response, status: number, title: string, message: string) {
  const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  res
    .status(status)
    .type("html")
    .set("Cache-Control", "no-store")
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Mrfqy Terminal</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1020;color:#e2e8f0;font:15px/1.6 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:440px;margin:24px;padding:32px;border-radius:20px;background:#111833;border:1px solid #1e2a4d;box-shadow:0 20px 60px rgba(0,0,0,.4)}
h1{margin:0 0 8px;font-size:20px;color:#fff}p{margin:0 0 24px;color:#94a3b8}
a{display:inline-block;margin-right:8px;padding:10px 16px;border-radius:12px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600}
a.alt{background:transparent;border:1px solid #334155;color:#cbd5e1}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(message)}</p><a href="${DASHBOARD}">Back to Mrfqy Cloud</a><a class="alt" href="/">Open Mrfqy Terminal</a></main></body></html>`);
}

async function signedInUser(req: Request): Promise<string | null> {
  const token = (req as Request & { cookies?: Record<string, string> }).cookies?.jwt;
  if (!token) return null;
  const payload = await AuthManager.getInstance().verifyJWTToken(token);
  if (!payload?.userId || payload.pendingTOTP || payload.purpose) return null;
  return payload.userId;
}

async function redeem(token: string, sub: string): Promise<{ ok: true; data: Opened } | { ok: false; message: string }> {
  const res = await fetch(`${mrfqyApiBase()}/api/v1/hosted-apps/terminal/tickets/redeem`, {
    method: "POST",
    headers: { authorization: clientAuthHeader(), "content-type": "application/json" },
    body: JSON.stringify({ token, sub }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return { ok: false, message: typeof body.message === "string" ? body.message : "This link can't be used." };
  return { ok: true, data: body as unknown as Opened };
}

async function saveHost(userId: string, server: Opened): Promise<number> {
  const parsed = parseKeyForStorage(server.privateKey);
  if (!parsed.success) throw new Error("Mrfqy sent a key that can't be read");
  const tag = `mrfqy-server:${server.serverId}`;
  const repo = createCurrentHostRepository();
  const existing = (await repo.listByUserId(userId)).find((h) =>
    String(h.tags ?? "").split(",").includes(tag),
  );
  const fields = {
    name: server.name || server.hostname,
    ip: server.host,
    port: server.port,
    sshPort: server.port,
    username: server.username,
    authType: "key",
    key: parsed.privateKey,
    keyPassword: null,
    keyType: parsed.keyType || "ssh-ed25519",
    password: null,
    tags: `${tag},Mrfqy Cloud`,
    notes: "Opened from Mrfqy Cloud. The key is managed by Mrfqy: turn one-click access off in your dashboard to remove it.",
  };
  if (existing) {
    await repo.updateEncryptedForUser(userId, existing.id, fields as never);
    return existing.id;
  }
  const created = await repo.createEncryptedForUser(userId, {
    userId,
    connectionType: "ssh",
    folder: "Mrfqy Cloud",
    statusCheckEnabled: 1,
    statusCheckInterval: 60,
    ...fields,
  });
  return created.id;
}

export function registerMrfqyOpenRoute(app: Express): void {
  app.get("/users/mrfqy/open", async (req: Request, res: Response) => {
    if (!mrfqyMode()) return page(res, 404, "Not available", "One-click open isn't set up on this server.");
    const ticket = typeof req.query.t === "string" ? req.query.t : "";
    const next = `/users/mrfqy/open?t=${ticket}`;
    if (!MRFQY_NEXT_RE.test(next)) return page(res, 400, "This link isn't valid", "Open the server again from your Mrfqy dashboard.");

    const userId = await signedInUser(req);
    if (!userId) return res.redirect(authorizeUrl(res, next));

    try {
      const sub = await mrfqySubForUser(userId);
      if (!sub) return page(res, 403, "Sign in with Mrfqy ID", "This account isn't linked to Mrfqy ID.");
      const result = await redeem(ticket, sub);
      if ("message" in result) return page(res, 403, "This link can't be used", result.message);
      const hostId = await saveHost(userId, result.data);
      reportEvent({ kind: "server_opened", sub, detail: { serverId: result.data.serverId } });
      res.cookie(MRFQY_OPEN_COOKIE, String(hostId), {
        httpOnly: false,
        secure: mrfqyPublicUrl().startsWith("https://"),
        sameSite: "strict",
        path: "/",
        maxAge: 120_000,
      });
      res.set("Cache-Control", "no-store");
      return res.redirect("/");
    } catch (error) {
      authLogger.warn("One-click open failed", {
        operation: "mrfqy_open",
        error: error instanceof Error ? error.message : String(error),
      });
      const message =
        error && typeof error === "object" && "code" in error && typeof (error as { message?: unknown }).message === "string"
          ? String((error as { message: string }).message)
          : "Something went wrong opening your server. Please try again from your Mrfqy dashboard.";
      return page(res, 500, "We couldn't open your server", message);
    }
  });
}
