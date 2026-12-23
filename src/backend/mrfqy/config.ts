/* Mrfqy Terminal: settings HQ manages in Mrfqy, fetched from the Mrfqy API. */

import { authLogger } from "../utils/logger.js";

export type MrfqyTerminalSettings = {
  enabled: boolean;
  newAccounts: boolean;
  notice: string;
  allowedPorts: number[];
  blockedCidrs: string[];
  maxSessionsPerUser: number;
  maxHostsPerUser: number;
  maxNewConnectionsPerHour: number;
  idleTimeoutMinutes: number;
  sessionRecording: boolean;
  recordingRetentionDays: number;
  auditRetentionDays: number;
  tunnels: boolean;
  fileTransferMaxMb: number;
};

/** Used until the first answer from Mrfqy, and whenever Mrfqy can't be reached. */
export const DEFAULT_SETTINGS: MrfqyTerminalSettings = {
  enabled: true,
  newAccounts: true,
  notice: "",
  allowedPorts: [22, 2222],
  blockedCidrs: [],
  maxSessionsPerUser: 3,
  maxHostsPerUser: 20,
  maxNewConnectionsPerHour: 30,
  idleTimeoutMinutes: 30,
  sessionRecording: true,
  recordingRetentionDays: 30,
  auditRetentionDays: 90,
  tunnels: false,
  fileTransferMaxMb: 100,
};

const REFRESH_MS = 30_000;

let current: { settings: MrfqyTerminalSettings; blockedSubs: Set<string> } = {
  settings: DEFAULT_SETTINGS,
  blockedSubs: new Set(),
};
let fetchedAt = 0;
let inflight: Promise<void> | null = null;

/** Mrfqy mode: on when the deployment provides the Mrfqy ID client. */
export function mrfqyMode(): boolean {
  return Boolean(process.env.MRFQY_OIDC_CLIENT_ID && process.env.MRFQY_OIDC_CLIENT_SECRET);
}

export function mrfqyIssuer(): string {
  return (process.env.MRFQY_OIDC_ISSUER || "https://api.mrfqy.com/api/v1/oidc").replace(/\/$/, "");
}

/** Server-to-server base, e.g. http://api:3001 inside the stack. */
export function mrfqyApiBase(): string {
  const explicit = process.env.MRFQY_API_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  return new URL(mrfqyIssuer()).origin;
}

export function mrfqyPublicUrl(): string {
  return (process.env.MRFQY_PUBLIC_URL || "https://terminal.mrfqy.com").replace(/\/$/, "");
}

export function clientAuthHeader(): string {
  const id = encodeURIComponent(process.env.MRFQY_OIDC_CLIENT_ID || "");
  const secret = encodeURIComponent(process.env.MRFQY_OIDC_CLIENT_SECRET || "");
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function refresh(): Promise<void> {
  try {
    const res = await fetch(`${mrfqyApiBase()}/api/v1/hosted-apps/terminal/config`, {
      headers: { authorization: clientAuthHeader(), accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = (await res.json()) as { settings?: Partial<MrfqyTerminalSettings>; blockedSubs?: string[] };
    current = {
      settings: { ...DEFAULT_SETTINGS, ...(body.settings ?? {}) },
      blockedSubs: new Set(Array.isArray(body.blockedSubs) ? body.blockedSubs : []),
    };
  } catch (error) {
    authLogger.warn("Could not refresh Mrfqy settings; keeping the last ones", {
      operation: "mrfqy_config",
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    fetchedAt = Date.now();
  }
}

/** Current settings; refreshes in the background, waits only on the first call. */
export async function mrfqySettings(): Promise<MrfqyTerminalSettings> {
  if (!mrfqyMode()) return DEFAULT_SETTINGS;
  if (Date.now() - fetchedAt > REFRESH_MS) {
    inflight ??= refresh().finally(() => {
      inflight = null;
    });
    if (fetchedAt === 0) await inflight;
  }
  return current.settings;
}

export async function isSubBlocked(sub: string | null | undefined): Promise<boolean> {
  if (!sub) return false;
  await mrfqySettings();
  return current.blockedSubs.has(sub);
}

// ── Activity for HQ ─────────────────────────────────────────────────────

type Event = { kind: string; sub?: string | null; detail?: Record<string, string | number | boolean> };
const queue: Event[] = [];
let timer: NodeJS.Timeout | null = null;

export function reportEvent(event: Event): void {
  if (!mrfqyMode()) return;
  if (queue.length < 500) queue.push(event);
  timer ??= setTimeout(flush, 10_000);
  timer.unref?.();
}

async function flush(): Promise<void> {
  timer = null;
  const batch = queue.splice(0, 200);
  if (!batch.length) return;
  try {
    await fetch(`${mrfqyApiBase()}/api/v1/hosted-apps/terminal/events`, {
      method: "POST",
      headers: { authorization: clientAuthHeader(), "content-type": "application/json" },
      body: JSON.stringify({ events: batch }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // HQ activity is best effort; the app keeps working without it.
  }
  if (queue.length) {
    timer = setTimeout(flush, 10_000);
    timer.unref?.();
  }
}

export async function reportUsage(rows: Array<{ sub: string; metric: string; value: number }>): Promise<void> {
  if (!mrfqyMode() || !rows.length) return;
  try {
    await fetch(`${mrfqyApiBase()}/api/v1/hosted-apps/terminal/usage`, {
      method: "POST",
      headers: { authorization: clientAuthHeader(), "content-type": "application/json" },
      body: JSON.stringify({ usage: rows }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // best effort
  }
}
