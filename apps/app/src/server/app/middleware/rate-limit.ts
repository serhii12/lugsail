// app: per-caller limits on Cloudflare's rate limiting binding.
// Keyed by user, or by the network of the caller when anonymous. Counters are per Cloudflare
// location, not global: a caller who reaches many locations gets the limit in each. This stops
// bursts. A hard cap per account needs a global count, for example in the database.
import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../env.ts";
import { problem } from "../problem.ts";
import { middleware } from "./known.ts";

const groupsOf = (part = ""): ReadonlyArray<string> => (part === "" ? [] : part.split(":"));

// The eight groups of an IPv6 address, or null for anything else.
const ipv6Groups = (address: string): ReadonlyArray<string> | null => {
  if (!/^[\da-f:.]+$/iu.test(address) || !URL.canParse(`http://[${address}]`)) {
    return null;
  }

  // The URL parser gives each address one spelling, with one run of zeros left out at most.
  const [before, after] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const [head, tail] = [groupsOf(before), groupsOf(after)];

  return [...head, ...Array.from({ length: 8 - head.length - tail.length }, () => "0"), ...tail];
};

// One customer gets at least 64 bits of IPv6 and can use a new address for each request, so the
// network counts. An IPv4 address counts whole, also in its IPv6 form, such as ::ffff:192.0.2.1.
const networkOf = (address: string): string => {
  const groups = ipv6Groups(address);

  if (groups === null) {
    return address;
  }

  return groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff"
    ? groups
        .slice(6)
        .map((group) => Number.parseInt(group, 16))
        .flatMap((pair) => [Math.floor(pair / 256), pair % 256])
        .join(".")
    : groups.slice(0, 4).join(":");
};

export const rateLimit = (
  scope: string,
  limiter: (env: Env) => RateLimit,
): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const caller =
      c.var.principal?.userId ?? networkOf(c.req.header("cf-connecting-ip") ?? "anonymous");

    const outcome = await limiter(c.env).limit({ key: `${scope}:${caller}` });

    if (!outcome.success) {
      c.var.event.set("rate_limited", scope);

      return problem(c, {
        status: 429,
        code: "rate-limited",
        headers: { "Retry-After": "60" },
      });
    }

    return next();
  });
