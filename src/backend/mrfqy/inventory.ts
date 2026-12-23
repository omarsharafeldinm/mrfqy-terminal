/*
 * Mrfqy Terminal → HQ: which servers each Mrfqy account has saved (name,
 * address, port, login user; never passwords or keys), plus usage numbers.
 * A full snapshot every 15 minutes.
 */

import { eq } from "drizzle-orm";
import { getDb } from "../database/db/index.js";
import { hosts, userExternalIdentities } from "../database/db/schema.js";
import { liveTerminalSessions } from "../hosts/live-terminal-sessions.js";
import { authLogger } from "../utils/logger.js";
import { clientAuthHeader, mrfqyApiBase, mrfqyMode, reportUsage } from "./config.js";
import { MRFQY_PROVIDER } from "./identity.js";

const EVERY_MS = 15 * 60_000;
let started = false;

async function snapshot(): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({
      id: hosts.id,
      userId: hosts.userId,
      name: hosts.name,
      ip: hosts.ip,
      port: hosts.port,
      username: hosts.username,
      sub: userExternalIdentities.subject,
    })
    .from(hosts)
    .innerJoin(userExternalIdentities, eq(userExternalIdentities.userId, hosts.userId))
    .where(eq(userExternalIdentities.providerId, MRFQY_PROVIDER));

  const resources = rows.map((r) => ({
    sub: String(r.sub),
    kind: "server",
    externalId: String(r.id),
    name: String(r.name || r.ip || ""),
    address: `${r.ip}:${r.port ?? 22}`,
    detail: { username: String(r.username ?? "") },
  }));
  await fetch(`${mrfqyApiBase()}/api/v1/hosted-apps/terminal/resources`, {
    method: "POST",
    headers: { authorization: clientAuthHeader(), "content-type": "application/json" },
    body: JSON.stringify({ complete: true, resources }),
    signal: AbortSignal.timeout(20_000),
  });

  const perUser = new Map<string, { sub: string; hosts: number }>();
  for (const r of rows) {
    const key = String(r.userId);
    const entry = perUser.get(key) ?? { sub: String(r.sub), hosts: 0 };
    entry.hosts++;
    perUser.set(key, entry);
  }
  const usage: Array<{ sub: string; metric: string; value: number }> = [];
  for (const [userId, entry] of perUser) {
    usage.push({ sub: entry.sub, metric: "hosts", value: entry.hosts });
    const live = await liveTerminalSessions.listForUser(userId);
    usage.push({ sub: entry.sub, metric: "liveSessions", value: live.length });
  }
  await reportUsage(usage);
}

export function startInventorySync(): void {
  if (started || !mrfqyMode() || process.env.VITEST) return;
  started = true;
  const run = () =>
    snapshot().catch((error) =>
      authLogger.warn("Mrfqy inventory sync failed", {
        operation: "mrfqy_inventory",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  setTimeout(run, 60_000).unref?.();
  setInterval(run, EVERY_MS).unref?.();
}
