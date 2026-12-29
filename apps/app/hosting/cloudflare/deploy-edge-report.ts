import type { Changes, EdgeRule, Stop } from "./edge.ts";

const ACTIONS = {
  block: "Block",
  challenge: "Managed Challenge",
  "skip-browser-check": "Skip, and tick only Browser Integrity Check",
} as const;

export const describeRule = ({ kind, ref, does, when }: EdgeRule): string =>
  [`${ref}: ${does}`, `Action: ${ACTIONS[kind]}`, `Expression:\n${when}`].join("\n");

const line = (what: string, refs: ReadonlyArray<string>): ReadonlyArray<string> =>
  refs.length === 0 ? [] : [`- ${what}: ${refs.join(", ")}`];

export const describeChanges = ({ added, changed, removed }: Changes): string =>
  [...line("Add", added), ...line("Change back", changed), ...line("Remove", removed)].join("\n");

const LOOK = "Look at the custom rules of the zone in the dashboard before you run this again.";

export const describeStop = (why: Stop, hostnames: ReadonlyArray<string>): string => {
  switch (why.kind) {
    case "no-zone":
      return "Cloudflare knows no zone with the ID in CLOUDFLARE_ZONE_ID.";
    case "wrong-zone":
      return `The zone ${why.name} does not hold every hostname of the app: ${hostnames.join(", ")}. Take the ID of the right zone.`;
    case "not-active":
      return `The zone ${why.name} is not active yet.`;
    case "denied":
      return "Cloudflare refused the token. It needs Zone WAF Write and Zone Read, on this one zone.";
    case "unknown":
      return `Nobody can tell what is on the zone. ${why.reason}${why.tryAgain ? " Try again in a few minutes." : ""}`;
    case "no-room":
      return `The zone would need ${why.needed} custom rules, and its plan has room for ${why.room}. Remove rules on the zone that you do not need, turn off a setting of EDGE, or take a bigger plan for the zone. Then run this again.`;
    case "refused":
      return `Cloudflare refused the rule ${why.ref}. ${why.reason}`;
    case "not-kept":
      return `The zone does not hold these rules as they were sent: ${why.refs.join(", ")}. ${LOOK}`;
    default:
      return `The rules that are not from this repo changed while this ran. ${LOOK}`;
  }
};
