/*
 * Mrfqy Terminal connection guard. Every outgoing SSH connection (direct or
 * the first jump host) goes through here: only public addresses, only the
 * ports HQ allows, a per-user hourly cap, and blocked accounts stopped.
 */

import dns from "dns/promises";
import { BlockList, isIP } from "net";
import { isBlockedAddress, isMetadataAddress } from "../utils/safe-outbound-fetch.js";
import { sshLogger } from "../utils/logger.js";
import { isSubBlocked, mrfqyMode, mrfqySettings, reportEvent } from "./config.js";
import { mrfqySubForUser } from "./identity.js";

export class MrfqyPolicyError extends Error {
  readonly status = 403;
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "MrfqyPolicyError";
  }
}

const recent = new Map<string, number[]>();

function extraBlockList(cidrs: string[]): BlockList {
  const list = new BlockList();
  const all = [...cidrs, ...(process.env.MRFQY_EXTRA_BLOCKED_CIDRS || "").split(",")];
  for (const raw of all) {
    const [net, bits] = raw.trim().split("/");
    if (!net || !bits) continue;
    const family = isIP(net);
    if (!family) continue;
    try {
      list.addSubnet(net, Number(bits), family === 4 ? "ipv4" : "ipv6");
    } catch {
      // ignore a malformed range
    }
  }
  return list;
}

function addressRefused(address: string, extra: BlockList): boolean {
  const family = isIP(address);
  if (!family) return true;
  return (
    isBlockedAddress(address) ||
    isMetadataAddress(address) ||
    extra.check(address, family === 4 ? "ipv4" : "ipv6")
  );
}

/** Whether a host and port could ever be saved (no DNS lookup, no counters). */
export async function checkSavedHost(host: string, port: number | null | undefined): Promise<void> {
  if (!mrfqyMode()) return;
  const settings = await mrfqySettings();
  const p = Number(port || 22);
  if (!settings.allowedPorts.includes(p)) {
    throw new MrfqyPolicyError(
      `Port ${p} isn't allowed. Mrfqy Terminal connects to SSH on port ${settings.allowedPorts.join(" or ")}.`,
      "port_not_allowed",
    );
  }
  const bare = String(host || "").trim().replace(/^\[|\]$/g, "");
  if (!bare) throw new MrfqyPolicyError("Enter the server's address.", "host_missing");
  if (isIP(bare) && addressRefused(bare, extraBlockList(settings.blockedCidrs))) {
    throw new MrfqyPolicyError(
      "Private, local and internal addresses can't be reached from Mrfqy Terminal. Use the server's public IP.",
      "address_not_allowed",
    );
  }
  if (/^(localhost|.*\.local|.*\.internal|.*\.lan)$/i.test(bare)) {
    throw new MrfqyPolicyError("Local network names can't be reached from Mrfqy Terminal.", "address_not_allowed");
  }
}

/**
 * Checks a connection about to be opened and returns the address to dial,
 * resolved once so a second DNS answer can't point somewhere else.
 */
export async function assertEgressAllowed(input: {
  host: string;
  port: number | null | undefined;
  userId?: string | null;
  countConnection?: boolean;
}): Promise<string> {
  if (!mrfqyMode()) return input.host;
  const settings = await mrfqySettings();
  const sub = await mrfqySubForUser(input.userId);
  const refuse = (message: string, code: string, detail: Record<string, string | number> = {}) => {
    reportEvent({ kind: "connection_refused", sub, detail: { reason: code, ...detail } });
    sshLogger.warn("Mrfqy policy refused a connection", { operation: "mrfqy_egress", code });
    return new MrfqyPolicyError(message, code);
  };

  if (!settings.enabled) throw refuse("Mrfqy Terminal is paused for maintenance.", "paused");
  if (await isSubBlocked(sub)) throw refuse("Your access to Mrfqy Terminal is suspended.", "blocked");

  const port = Number(input.port || 22);
  if (!settings.allowedPorts.includes(port)) {
    throw refuse(
      `Port ${port} isn't allowed. Mrfqy Terminal connects to SSH on port ${settings.allowedPorts.join(" or ")}.`,
      "port_not_allowed",
      { port },
    );
  }

  const bare = String(input.host || "").trim().replace(/^\[|\]$/g, "");
  const extra = extraBlockList(settings.blockedCidrs);
  let addresses: string[];
  if (isIP(bare)) {
    addresses = [bare];
  } else {
    try {
      addresses = (await dns.lookup(bare, { all: true, verbatim: true })).map((a) => a.address);
    } catch {
      throw refuse(`Couldn't find the server "${bare}". Check the address.`, "dns_failed");
    }
  }
  if (!addresses.length || addresses.some((a) => addressRefused(a, extra))) {
    throw refuse(
      "Private, local and internal addresses can't be reached from Mrfqy Terminal. Use the server's public IP.",
      "address_not_allowed",
    );
  }

  if (input.countConnection !== false && input.userId) {
    const now = Date.now();
    const list = (recent.get(input.userId) ?? []).filter((t) => now - t < 3600_000);
    if (list.length >= settings.maxNewConnectionsPerHour) {
      reportEvent({ kind: "limit_reached", sub, detail: { limit: "maxNewConnectionsPerHour", value: settings.maxNewConnectionsPerHour } });
      throw new MrfqyPolicyError(
        `You've opened ${settings.maxNewConnectionsPerHour} connections in the last hour. Please wait a little and try again.`,
        "rate_limited",
      );
    }
    list.push(now);
    recent.set(input.userId, list);
  }
  return addresses[0];
}
