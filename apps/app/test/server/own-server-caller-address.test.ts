import { expect, it } from "vite-plus/test";

import { addressOf } from "../../hosting/own-server/caller-address.ts";

const PROXY = "172.18.0.2";
const EDGE = "198.51.100.1";
const VISITOR = "203.0.113.7";

it.each([
  ["the visitor, behind Cloudflare and kamal-proxy", `${VISITOR}, ${EDGE}`, VISITOR],
  ["the visitor, not what the visitor wrote", `1.1.1.1, 2.2.2.2, ${VISITOR}, ${EDGE}`, VISITOR],
])("counts calls by %s", (_case, forwarded, expected) => {
  expect(addressOf(forwarded, PROXY)).toBe(expected);
});

it.each([
  ["only one proxy added an address", "1.1.1.1", PROXY],
  ["no proxy added one", undefined, PROXY],
  ["the other end of the connection is not known", `1.1.1.1, ${VISITOR}, ${EDGE}`, undefined],
])("knows no address when %s, also with a forged one", (_case, forwarded, peer) => {
  expect(addressOf(forwarded, peer)).toBeUndefined();
});
