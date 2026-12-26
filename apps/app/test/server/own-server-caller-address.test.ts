import { expect, it } from "vite-plus/test";

import { addressOf } from "../../hosting/own-server/caller-address.ts";

const PROXY = "172.18.0.2";
const EDGE = "198.51.100.1";
const VISITOR = "203.0.113.7";

it.each([
  ["the visitor, behind Cloudflare and kamal-proxy", `${VISITOR}, ${EDGE}`, VISITOR],
  ["the visitor, not what the visitor wrote", `1.1.1.1, 2.2.2.2, ${VISITOR}, ${EDGE}`, VISITOR],
  ["the first one that is known, with fewer proxies", EDGE, EDGE],
  ["the other end of the connection, with no proxy", undefined, PROXY],
])("counts calls by %s", (_case, forwarded, expected) => {
  expect(addressOf(forwarded, PROXY)).toBe(expected);
});
