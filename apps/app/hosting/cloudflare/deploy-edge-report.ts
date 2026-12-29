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

const describeRefusal = ({ ref, reason }: { readonly ref: string; readonly reason: string }) =>
  `Cloudflare refused the rule ${ref}. ${reason}`;

const describeNoRoom = ({ needed, room, refused }: Extract<Stop, { kind: "no-room" }>): string =>
  [
    ...(refused === undefined ? [] : [describeRefusal(refused)]),
    `The zone would need ${needed} custom rules, and its plan has room for ${room}. Remove rules on the zone that you do not need, or take a bigger plan for the zone. Then run this again.`,
  ].join(" ");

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
      return describeNoRoom(why);
    case "refused":
      return describeRefusal(why);
    case "not-kept":
      return `The zone does not hold these rules as they were sent: ${why.refs.join(", ")}. ${LOOK}`;
    default:
      return `The rules that are not from this repo changed while this ran. ${LOOK}`;
  }
};
