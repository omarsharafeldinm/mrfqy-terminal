/* Mrfqy Terminal: checks a saved host before it is written. */

import { mrfqyMode, mrfqySettings, reportEvent } from "./config.js";
import { checkSavedHost, MrfqyPolicyError } from "./egress.js";
import { mrfqySubForUser } from "./identity.js";

export async function guardHostWrite(
  userId: string | null | undefined,
  record: Record<string, unknown>,
  options: { isNew: boolean; countExisting?: () => Promise<number> },
): Promise<void> {
  if (!mrfqyMode()) return;
  const touchesAddress = "ip" in record || "port" in record || options.isNew;
  if (touchesAddress && ("ip" in record || options.isNew)) {
    await checkSavedHost(String(record.ip ?? ""), record.port as number | undefined);
  } else if ("port" in record) {
    await checkSavedHost("example.com", record.port as number | undefined);
  }
  if (options.isNew && options.countExisting && userId) {
    const settings = await mrfqySettings();
    const count = await options.countExisting();
    if (count >= settings.maxHostsPerUser) {
      reportEvent({
        kind: "limit_reached",
        sub: await mrfqySubForUser(userId),
        detail: { limit: "maxHostsPerUser", value: settings.maxHostsPerUser },
      });
      throw new MrfqyPolicyError(
        `You can save up to ${settings.maxHostsPerUser} servers in Mrfqy Terminal. Remove one to add another.`,
        "host_limit",
      );
    }
  }
}
