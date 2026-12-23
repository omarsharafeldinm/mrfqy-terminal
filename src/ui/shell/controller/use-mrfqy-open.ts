import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";

/** Set by the server after a one-click open from the Mrfqy dashboard. */
const COOKIE = "mrfqy_open";

function takeOpenCookie(): number | null {
  const match = document.cookie.match(/(?:^|;\s*)mrfqy_open=(\d{1,12})(?:;|$)/);
  if (!match) return null;
  document.cookie = `${COOKIE}=; Max-Age=0; Path=/; SameSite=Strict`;
  return Number(match[1]);
}

/**
 * Opens the server the person just chose in Mrfqy Cloud. The cookie is
 * strict same-site and set only by the server after it redeemed their
 * one-time ticket, so a link from elsewhere can't trigger a connection.
 */
export function useMrfqyOpen<H extends { id: number | string }>({
  hostsRef,
  hostsLoaded,
  connectHost,
}: {
  hostsRef: MutableRefObject<H[]>;
  hostsLoaded: boolean;
  connectHost: (host: H) => void;
}): void {
  const wanted = useRef<number | null | undefined>(undefined);
  if (wanted.current === undefined) wanted.current = takeOpenCookie();
  const connectRef = useRef(connectHost);
  connectRef.current = connectHost;

  useEffect(() => {
    if (!hostsLoaded || wanted.current == null) return;
    const id = wanted.current;
    wanted.current = null;
    const host = hostsRef.current.find((h) => Number(h.id) === id);
    if (host) connectRef.current(host);
  }, [hostsLoaded, hostsRef]);
}
