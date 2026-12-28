import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { APP_PATTERNS } from "../../hosting/app-addresses.ts";
import {
  type EdgeRequest,
  type EdgeRule,
  edgeProblems,
  edgeRules,
  fateOf,
} from "../../hosting/cloudflare/edge.ts";
import { VERIFY_AGENT } from "../../hosting/cloudflare/verify-agent.ts";
import { DEV_ASSETS } from "../../scripts/site-dev.ts";
import { siteInput } from "../../scripts/site-input.ts";
import { createApp } from "../../src/server/app/app.ts";
import { stripePayments } from "../../src/server/app/stripe.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { buildSite } from "../../src/site/site.ts";
import { SHARED_LISTS } from "../support/cloudflare-scanner-lists.ts";
import { testDependencies } from "../support/server.ts";

const HOST = "app.example.com";
const appAt = (...domains: ReadonlyArray<string>) => ({ name: "harbor", domains });
const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";
const OFF = { challengeCountries: [], challengeNetworks: [] };

// Both settings on, so that every rule is asked.
const RULES = edgeRules(appAt(HOST), {
  challengeCountries: ["SG", "TR"],
  challengeNetworks: [64_496],
});

type Caller = Omit<EdgeRequest, "host" | "path">;

const names = [
  "browser",
  "no User-Agent",
  "a listed country",
  "a listed network",
  "a known bot",
] as const;

const CALLERS = {
  browser: { userAgent: BROWSER, country: "DE", network: 64_511 },
  "no User-Agent": { country: "DE", network: 64_511 },
  "a listed country": { userAgent: BROWSER, country: "SG", network: 64_511 },
  "a listed network": { userAgent: BROWSER, country: "DE", network: 64_496 },
  "a known bot": { userAgent: "Bot/1.0", country: "SG", network: 64_496, knownBot: true },
} satisfies Record<(typeof names)[number], Caller>;

const filled = (pattern: string): string =>
  pattern.replaceAll(/:\w+/gu, () => newPublicId()).replaceAll("*", "sample");

const app = createApp({ ...testDependencies(), payments: stripePayments() });

const ROUTES = [...new Set(app.routes.map(({ path }) => filled(path)))].map((path) =>
  path.startsWith("/") ? path : `/${path}`,
);

const sites = await Promise.all(
  // Only the posts for the browser tests are sure to be there.
  ["production", "e2e"].map((mode) => buildSite(siteInput(mode, DEV_ASSETS))),
);

const PAGES = sites.flatMap(({ addresses, files }) =>
  addresses.concat([...files.keys()].map((name) => `/${name}`)),
);

const WELL_KNOWN = [
  "acme-challenge/token-1",
  "pki-validation/file.txt",
  "jwks.json",
  "openid-configuration",
  "security.txt",
].map((name) => `/.well-known/${name}`);

const ADDRESSES = [
  ...new Set([
    ...ROUTES,
    ...PAGES,
    ...APP_PATTERNS.map(filled),
    ...WELL_KNOWN,
    // The random part of a built file can hold any letter and a dash.
    "/assets/x-Bwp-3xYz.js",
  ]),
];

const kindAt = (path: string, caller: Caller, rules: ReadonlyArray<EdgeRule> = RULES) =>
  fateOf(rules, { host: HOST, path, ...caller }).kind;

const blockedBy = (when: string): ReadonlyArray<string> => {
  const list = [{ kind: "block", ref: "list", does: "", when }] as const;

  return ADDRESSES.filter((path) => kindAt(path, CALLERS.browser, list) !== "passes");
};

// Each quoted word of a list, as a path that the list looks for.
const probesOf = (list: string) =>
  [...list.matchAll(/"([^"]+)"/gu)].flatMap(([, word = ""]) => [
    word,
    `/${word}`,
    `/x.${word}`,
    `/x${word}`,
    `${word}x`,
    `/x/${word}/y`,
  ]);

describe("the addresses of the app", () => {
  it("are all asked here, also the webhook of Stripe", () => {
    expect(ADDRESSES).toEqual(
      expect.arrayContaining([
        "/api/openapi.json",
        "/api/actions.md",
        "/api/stripe/webhook",
        "/auth/callback",
        "/up",
        "/version.json",
        "/llms.txt",
        "/robots.txt",
        "/sitemap.xml",
        "/blog/ink",
        "/blog/ink.md",
      ]),
    );
  });

  // When this fails, cut the word that hits the address out of rules.ts.
  it.each(names)("are never blocked, and every rule is read, for %s", (name) => {
    const wrong = ADDRESSES.flatMap((path) => {
      const fate = fateOf(RULES, { host: HOST, path, ...CALLERS[name] });

      return fate.kind === "blocked" || fate.kind === "not-read" ? [{ path, fate }] : [];
    });

    expect(wrong).toEqual([]);
  });

  it.each(["browser", "a known bot"] as const)("all pass for %s", (name) => {
    expect(ADDRESSES.filter((path) => kindAt(path, CALLERS[name]) !== "passes")).toEqual([]);
  });

  it.each(names)("under /api/ and /webhooks/ pass for %s", (name) => {
    const machines = [...ADDRESSES, "/webhooks/any"].filter((path) =>
      /^\/(?:api|webhooks)\//u.test(path),
    );

    expect(machines.filter((path) => kindAt(path, CALLERS[name]) !== "passes")).toEqual([]);
    expect(machines).toContain("/api/openapi.json");
  });

  it("under /.well-known/ pass, but not from a listed country", () => {
    for (const path of WELL_KNOWN) {
      expect(names.filter((name) => kindAt(path, CALLERS[name]) !== "passes")).toEqual([
        "a listed country",
      ]);
    }
  });

  // Or Cloudflare refuses a script or a webhook before our rules can let it through.
  it("skip Browser Integrity Check where machines call, and nowhere else", () => {
    const skipped = ADDRESSES.filter((path) => {
      const fate = fateOf(RULES, { host: HOST, path, ...CALLERS.browser });

      return fate.kind === "passes" && !fate.browserCheck;
    });

    expect(skipped).toEqual(
      expect.arrayContaining([
        "/api/openapi.json",
        "/api/actions.md",
        "/api/stripe/webhook",
        ...WELL_KNOWN,
      ]),
    );
    expect(skipped).toEqual(
      ADDRESSES.filter((path) => /^\/(?:mcp$|(?:api|webhooks|\.well-known)\/)/u.test(path)),
    );
    expect(ADDRESSES).toContain("/blog/ink");
    expect(skipped).not.toContain("/blog/ink");
  });

  it("skip Browser Integrity Check on our own hostname only", () => {
    expect(fateOf(RULES, { host: "other.example.com", path: "/api/openapi.json" })).toEqual({
      kind: "passes",
      browserCheck: true,
    });
    expect(fateOf(RULES, { host: HOST, path: "/webhooks/any" })).toEqual({
      kind: "passes",
      browserCheck: false,
    });
  });

  // On purpose: the rules spare only the API, the MCP door, the webhooks and /.well-known/.
  it.each(["/", "/up", "/version.json", "/auth/login", "/auth/callback", "/blog/ink.md"])(
    "%s is challenged for the callers that a rule names",
    (path) => {
      expect(names.map((name) => kindAt(path, CALLERS[name]))).toEqual([
        "passes",
        "challenged",
        "challenged",
        "challenged",
        "passes",
      ]);
    },
  );

  it.each(["other.example.com", "example.com", "app.example.com.example.net"])(
    "are only ours: %s in the same zone passes",
    (host) => {
      const asked = [...ADDRESSES, "/.env", "/wp-login.php", "/new/", "/old/"].flatMap((path) =>
        names.map((name) => fateOf(RULES, { host, path, ...CALLERS[name] }).kind),
      );

      expect(new Set(asked)).toEqual(new Set(["passes"]));
    },
  );
});

describe("a scanner", () => {
  it.each([
    "/.env",
    "/api/.env",
    "/assets/.env",
    "/api/v1/.git/config",
    "/wp-login.php",
    "/xmlrpc.php",
    "/api/graphql",
    "/backup/db.sql",
    "/.well-known/",
    "/v3/openapi.json",
  ])("is blocked at %s", (path) => {
    expect(names.map((name) => fateOf(RULES, { host: HOST, path, ...CALLERS[name] }))).toEqual(
      names.map(() => ({ kind: "blocked", by: "edge_scanners_harbor" })),
    );
  });

  it("is blocked with the hostname in capital letters, and by its query", () => {
    expect(fateOf(RULES, { host: "APP.Example.com", path: "/.env" }).kind).toBe("blocked");
    expect(kindAt("/", { ...CALLERS.browser, query: "f=livewire.min.js.map" })).toBe("blocked");
  });
});

describe("the two shared lists", () => {
  it("would block addresses of this app, and this test sees it", () => {
    expect(blockedBy(SHARED_LISTS.first)).toEqual(["/api/openapi.json"]);
    expect(blockedBy(SHARED_LISTS.second)).toEqual(
      expect.arrayContaining(["/blog/ink", "/assets/x-Bwp-3xYz.js"]),
    );
  });

  // What our rule leaves out on purpose.
  it.each([
    ["first", (path: string) => path === "/api/openapi.json"],
    ["second", (path: string) => path.startsWith("/blog/") || path.includes("wp-")],
  ] as const)("are in our rule: the %s one", (name, isSpared) => {
    const when = SHARED_LISTS[name];
    const list = [{ kind: "block", ref: "list", does: "", when }] as const;

    const wanted = probesOf(when).filter(
      (path) => path.startsWith("/") && !isSpared(path) && kindAt(path, {}, list) === "blocked",
    );

    expect(wanted.length).toBeGreaterThan(10);
    expect(wanted.filter((path) => kindAt(path, {}) !== "blocked")).toEqual([]);
  });
});

describe("the settings", () => {
  it("are off, and then no rule looks at a country or a network, or stops deploy:verify", () => {
    const rules = edgeRules(appAt(HOST), OFF);

    expect(rules.map(({ ref, kind }) => [ref, kind])).toEqual([
      ["edge_scanners_harbor", "block"],
      ["edge_empty_user_agent_harbor", "challenge"],
      ["edge_machines_harbor", "skip-browser-check"],
    ]);
    expect(kindAt("/", CALLERS["a listed country"], rules)).toBe("passes");
    expect(kindAt("/", CALLERS["a listed network"], rules)).toBe("passes");

    const deployVerify = { userAgent: VERIFY_AGENT, country: "SG" };

    expect(kindAt("/", deployVerify, rules)).toBe("passes");
    expect(kindAt("/site/site-a1b2.css", deployVerify, rules)).toBe("passes");
  });

  it("make at most five rules, which is all that a Free zone has", () => {
    expect(RULES).toHaveLength(5);
    expect(new Set(RULES.map(({ ref }) => ref)).size).toBe(5);
  });

  it("give one text for one list, in any order", () => {
    const [a, b] = [
      ["TR", "SG", "TR"],
      ["SG", "TR"],
    ].map((challengeCountries) => edgeRules(appAt(HOST), { ...OFF, challengeCountries }));

    expect(a).toEqual(b);
  });

  it("take more than one hostname", () => {
    const rules = edgeRules(appAt(HOST, "Shop.example.com"), OFF);
    const env = { path: "/.env", ...CALLERS.browser };

    expect(
      [HOST, "shop.example.com", "other.example.com"].map(
        (host) => fateOf(rules, { host, ...env }).kind,
      ),
    ).toEqual(["blocked", "blocked", "passes"]);
    expect(edgeProblems(appAt(HOST, "Shop.example.com"), OFF)).toEqual([]);
  });

  it("are refused when a list is wrong", () => {
    const countries = ['DE"} or (http.host ne "', "de", "DEU"].map((code) =>
      edgeProblems(appAt(HOST), { ...OFF, challengeCountries: [code] }),
    );

    const networks = [0, -1, 1.5, 4_294_967_296, Number.NaN].map((network) =>
      edgeProblems(appAt(HOST), { ...OFF, challengeNetworks: [network] }),
    );

    expect(countries).toEqual(
      countries.map(() => [expect.stringContaining("EDGE.challengeCountries")]),
    );
    expect(networks).toEqual(
      networks.map(() => [expect.stringContaining("EDGE.challengeNetworks")]),
    );
    expect(edgeProblems(appAt(), OFF)).toEqual([expect.stringContaining("need a hostname")]);
    expect(edgeProblems(appAt('x" or "'), OFF)).toEqual([
      expect.stringContaining("need a hostname"),
    ]);
  });

  it.each(["", "my app", "a.b"])("are refused for an app with the name %j", (name) => {
    expect(edgeProblems({ name, domains: [HOST] }, OFF)).toEqual([
      expect.stringContaining("need the name of the app"),
    ]);
  });

  it("are refused when a text gets longer than Cloudflare takes", () => {
    const label = "a".repeat(60);
    const hostOf = (length: number) => `${`${label}.`.repeat(4)}example.com`.slice(-length);

    expect(edgeProblems(appAt(hostOf(229)), OFF)).toEqual([]);
    expect(edgeProblems(appAt(hostOf(230)), OFF)).toEqual([
      "The rule edge_scanners_harbor has 4097 characters, and Cloudflare takes 4096. Use fewer hostnames, countries or networks.",
    ]);

    const challengeNetworks = Array.from({ length: 800 }, (_, index) => 64_496 + index);

    expect(edgeProblems(appAt(HOST), { ...OFF, challengeNetworks })).toEqual([
      expect.stringContaining("The rule edge_networks_harbor has"),
    ]);
  });
});

it("is the one place with the text of a rule", () => {
  const root = join(import.meta.dirname, "../../../..");

  const found = globSync(["apps/app/{hosting,scripts,src}/**/*.ts", "docs/**/*.md"], { cwd: root })
    .filter((path) => readFileSync(join(root, path), "utf8").includes("http.request.uri"))
    .map((path) => path.replace(/^.*\//u, ""));

  expect(found.toSorted()).toEqual(["reader.ts", "rules.ts"]);
});
