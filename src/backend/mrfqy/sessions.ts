/* Mrfqy Terminal: cap on open terminal sessions per user. */

import { liveTerminalSessions } from "../hosts/live-terminal-sessions.js";
import { getRegistration } from "../plugins/service-registry.js";
import { mrfqyMode, mrfqySettings, reportEvent } from "./config.js";
import { MrfqyPolicyError } from "./egress.js";
import { mrfqySubForUser } from "./identity.js";

/** The plugin that runs SSH terminals is whichever provides their live sessions. */
function terminalPluginId(): string | undefined {
  return getRegistration("sessions.live", "ssh")?.pluginId;
}

export async function assertSessionSlot(pluginId: string, userId: string | null | undefined): Promise<void> {
  if (!mrfqyMode() || pluginId !== terminalPluginId() || !userId) return;
  const settings = await mrfqySettings();
  const open = (await liveTerminalSessions.listForUser(userId)).length;
  if (open >= settings.maxSessionsPerUser) {
    reportEvent({
      kind: "limit_reached",
      sub: await mrfqySubForUser(userId),
      detail: { limit: "maxSessionsPerUser", value: settings.maxSessionsPerUser },
    });
    throw new MrfqyPolicyError(
      `You can have ${settings.maxSessionsPerUser} terminal sessions open at once. Close one to open another.`,
      "session_limit",
    );
  }
}
