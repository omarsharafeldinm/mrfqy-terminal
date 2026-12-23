/* Maps a Mrfqy Terminal user to their Mrfqy account id (the OpenID sub). */

import { createCurrentUserAuthRepository } from "../database/repositories/factory.js";

export const MRFQY_PROVIDER = "mrfqy";

const cache = new Map<string, { sub: string | null; at: number }>();

export async function mrfqySubForUser(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.sub;
  const identities = await createCurrentUserAuthRepository().listIdentitiesForUser(userId);
  const sub = identities.find((i) => i.providerId === MRFQY_PROVIDER)?.subject ?? null;
  cache.set(userId, { sub, at: Date.now() });
  return sub;
}
