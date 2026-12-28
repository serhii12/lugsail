import { expect, it } from "vite-plus/test";

import { edgeRules, fateOf } from "../../hosting/cloudflare/edge.ts";

const host = "app.example.com";

// Both settings on, so that every rule is asked.
const RULES = edgeRules(
  { name: "harbor", domains: [host] },
  { challengeCountries: ["SG"], challengeNetworks: [64_496] },
);

const AGENT = { userAgent: "agent/1.0", country: "DE", network: 64_511 };

const CALLERS = [
  ["an agent", AGENT],
  ["no User-Agent", { ...AGENT, userAgent: "" }],
  ["a listed country", { ...AGENT, country: "SG" }],
  ["a listed network", { ...AGENT, network: 64_496 }],
] as const;

it.each(CALLERS)("lets %s reach the MCP door and its metadata, and nothing near them", (_, by) => {
  const at = (path: string) => fateOf(RULES, { host, path, ...by });
  const through = { kind: "passes", browserCheck: false };

  expect(at("/mcp")).toEqual(through);
  expect(at("/.well-known/oauth-protected-resource/mcp")).toEqual(through);

  for (const path of ["/mcp/", "/mcp/x", "/mcpx", "/x/mcp"]) {
    expect(at(path)).toEqual(at("/blog/ink"));
  }
});
