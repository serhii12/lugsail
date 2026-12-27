// kamal-proxy, and Cloudflare in front of it. Each one adds the address that it got the request from
// to the end of X-Forwarded-For. Change this when you add or remove a proxy.
const PROXIES = 2;

// Counts from the end, because a caller can write anything at the start. `peer` is the other end of
// the connection. With no peer, or fewer addresses than proxies, it is undefined and never a guess: all
// such callers then share one limit.
export const addressOf = (
  forwarded: string | undefined,
  peer: string | undefined,
): string | undefined => {
  if (peer === undefined) {
    return undefined;
  }

  const added = (forwarded ?? "").split(",").flatMap((part) => part.trim() || []);

  return [...added, peer].at(-1 - PROXIES);
};
