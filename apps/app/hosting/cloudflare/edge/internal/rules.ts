import type { EdgeSettings } from "../../../../settings.ts";
import { isHostname } from "../../../addresses.ts";
import type { EdgeApp, EdgeRule } from "../../edge.ts";

// The most that Cloudflare takes: https://developers.cloudflare.com/ruleset-engine/rules-language/expressions/
const LONGEST = 4_096;

const LAST_NETWORK = 4_294_967_295;

// Two public lists as one rule, because a Free zone has only five. What is not here, on purpose:
// `/blog/`, where the posts are, and `contains "wp-"`, which the random name of a built file can hold.
const SCANNERS =
  '(http.request.uri.path.extension in {"php" "php7" "php8" "phps" "phtml" "asp" "aspx" "jsp" "cgi" "pl" "rb" "py" "sh" "yml" "yaml" "env" "key" "pem" "sql" "bak" "old" "orig" "swp" "tfstate" "ini" "conf" "toml" "axd" "lock" "dist" "tar" "gz" "zip" "rar" "7z" "log" "bz2" "zst" "xz" "tgz"} and not (http.request.uri.path in {"/index.php" "/search/portal.php"} or starts_with(http.request.uri.path, "/index.php/"))) or (http.request.uri.path contains "/." and not http.request.uri.path contains "/.well-known/") or (http.request.uri.path contains "/phpmyadmin") or (http.request.uri.path contains "/phpinfo") or (http.request.uri.path contains "/wp-login") or (http.request.uri.path contains "/wp-admin") or (http.request.uri.path contains "/wp-includes") or (http.request.uri.path contains "/wp-content") or (http.request.uri.path contains "/wp-config") or (http.request.uri.path contains "/wp-cron") or (http.request.uri.path contains "/wp-json") or (http.request.uri.path contains "/xmlrpc") or (http.request.uri.path contains "/etc/passwd") or (http.request.uri.path contains "/proc/self/environ") or (http.request.uri.path in {"/graphql" "/api/graphql" "/v1/graphql" "/actuator" "/_profiler" "/_ignition" "/_debugbar" "/server-status" "/v2/api-docs" "/api/env" "/api/config" "/manager/html"}) or (starts_with(http.request.uri.path, "/graphql/") or starts_with(http.request.uri.path, "/api/graphql/") or starts_with(http.request.uri.path, "/v1/graphql/") or starts_with(http.request.uri.path, "/actuator/") or starts_with(http.request.uri.path, "/_profiler/") or starts_with(http.request.uri.path, "/_ignition/") or starts_with(http.request.uri.path, "/_debugbar/") or starts_with(http.request.uri.path, "/debug/") or starts_with(http.request.uri.path, "/@fs/") or starts_with(http.request.uri.path, "/cgi-bin/") or starts_with(http.request.uri.path, "/vendor/phpunit/") or starts_with(http.request.uri.path, "/solr/") or starts_with(http.request.uri.path, "/jmx-console/") or starts_with(http.request.uri.path, "/invoker/") or starts_with(http.request.uri.path, "/swagger/") or starts_with(http.request.uri.path, "/ssl/") or starts_with(http.request.uri.path, "/owa/") or starts_with(http.request.uri.path, "/autodiscover/") or starts_with(http.request.uri.path, "/boaform/") or starts_with(http.request.uri.path, "/geoserver/") or starts_with(http.request.uri.path, "/druid/") or starts_with(http.request.uri.path, "/nacos/") or starts_with(http.request.uri.path, "/jenkins/") or starts_with(http.request.uri.path, "/wp/") or starts_with(http.request.uri.path, "/modules/revslider") or starts_with(http.request.uri.path, "/api/v1/pods")) or (ends_with(http.request.uri.path, "config.json") or ends_with(http.request.uri.path, "secrets.json") or ends_with(http.request.uri.path, "credentials.json") or ends_with(http.request.uri.path, "service-account.json") or ends_with(http.request.uri.path, "service_account.json") or ends_with(http.request.uri.path, "key.json") or ends_with(http.request.uri.path, "firebase-adminsdk.json") or ends_with(http.request.uri.path, "env.json") or ends_with(http.request.uri.path, "settings.json") or ends_with(http.request.uri.path, "composer.json") or ends_with(http.request.uri.path, "package.json") or ends_with(http.request.uri.path, "appsettings.development.json") or ends_with(http.request.uri.path, "appsettings.production.json") or (ends_with(http.request.uri.path, "openapi.json") and http.request.uri.path ne "/api/openapi.json") or ends_with(http.request.uri.path, "swagger.json")) or (http.request.uri.query contains "livewire.min.js.map") or (http.request.uri.path in {"/.well-known/"}) or (starts_with(http.request.uri.path, "/old/")) or (starts_with(http.request.uri.path, "/new/")) or (starts_with(http.request.uri.path, "/wordpress/")) or (starts_with(http.request.uri.path, "/backup/"))';

const MACHINES =
  'starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/webhooks/") or starts_with(http.request.uri.path, "/.well-known/") or http.request.uri.path eq "/mcp"';

const EMPTY_USER_AGENT = `(http.user_agent eq "") and not (${MACHINES})`;

// An agent reads the second address to learn where to sign in.
const countries = (list: string) =>
  `((ip.src.country in {${list}}) and not (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/webhooks/") or http.request.uri.path in {"/mcp" "/.well-known/oauth-protected-resource/mcp"}))`;

const networks = (list: string) => `(ip.src.asnum in {${list}}) and not (${MACHINES})`;

// Two spellings of one text are two rules for Cloudflare, so the lists have one order.
const listOf = (items: ReadonlyArray<string>): string => [...new Set(items)].toSorted().join(" ");

const quoted = (items: ReadonlyArray<string>): string => listOf(items.map((item) => `"${item}"`));

// Keep the name of a rule that is gone, or it stays on the zones that have it.
const NAMES = [
  "edge_scanners",
  "edge_empty_user_agent",
  "edge_machines",
  "edge_countries",
  "edge_networks",
] as const;

type Name = (typeof NAMES)[number];

// Cloudflare asks only that a ref is not empty, and is there once:
// https://developers.cloudflare.com/terraform/troubleshooting/rule-id-changes/
const refOf = (app: string, name: Name): string => `${name}_${app}`;

// Every ref that a rule of this app can have.
export const refsOf = (app: string): ReadonlySet<string> =>
  new Set(NAMES.map((name) => refOf(app, name)));

// The rules of this app. A rule counts for the whole zone, so each one names the hostnames of the app.
export const edgeRules = (
  { name: app, domains }: EdgeApp,
  { challengeCountries, challengeNetworks }: EdgeSettings,
): ReadonlyArray<EdgeRule> => {
  const names = domains.map((name) => name.toLowerCase());
  const ours = names.length === 1 ? `eq "${names.join("")}"` : `in {${quoted(names)}}`;

  const rule = (kind: EdgeRule["kind"], name: Name, does: string, when: string): EdgeRule => ({
    kind,
    ref: refOf(app, name),
    does: `${does} From the repo of ${app}: change it in hosting/cloudflare/edge/internal/rules.ts.`,
    when: `lower(http.host) ${ours} and ${when}`,
  });

  const always = [
    rule("block", "edge_scanners", "Block what scanners look for.", `(${SCANNERS})`),
    rule(
      "challenge",
      "edge_empty_user_agent",
      "Challenge a call to a page with no User-Agent.",
      `(${EMPTY_USER_AGENT})`,
    ),
    rule(
      "skip-browser-check",
      "edge_machines",
      "Let callers that are no browser reach the API.",
      `(${MACHINES})`,
    ),
  ];

  const chosen = [
    [
      challengeCountries,
      "edge_countries",
      "Challenge pages for some countries.",
      countries(quoted(challengeCountries)),
    ],
    [
      challengeNetworks,
      "edge_networks",
      "Challenge pages for some networks.",
      networks(listOf(challengeNetworks.map(String))),
    ],
  ] as const;

  return [
    ...always,
    ...chosen.flatMap(([list, name, does, when]) =>
      list.length === 0 ? [] : [rule("challenge", name, does, `not cf.client.bot and ${when}`)],
    ),
  ];
};

// What a person must fix before the rules can go to Cloudflare.
export const edgeProblems = (app: EdgeApp, settings: EdgeSettings): ReadonlyArray<string> => {
  const countriesFit = settings.challengeCountries.every((code) => /^[A-Z]{2}$/u.test(code));

  const networksFit = settings.challengeNetworks.every(
    (network) => Number.isInteger(network) && network > 0 && network <= LAST_NETWORK,
  );

  const wrong = [
    /^[\w-]+$/u.test(app.name)
      ? ""
      : "The rules at the edge need the name of the app in their refs. In cloudflare.config.ts, use only letters, digits, - and _ in it.",
    app.domains.length > 0 && app.domains.every(isHostname)
      ? ""
      : "The rules at the edge need a hostname. Set the production domains in cloudflare.config.ts.",
    countriesFit
      ? ""
      : "The setting EDGE.challengeCountries must have codes of two capital letters, such as DE.",
    networksFit ? "" : "The setting EDGE.challengeNetworks must have the numbers of networks.",
  ].filter((problem) => problem !== "");

  const tooLong = edgeRules(app, settings).flatMap(({ ref, when }) =>
    when.length > LONGEST
      ? [
          `The rule ${ref} has ${when.length} characters, and Cloudflare takes ${LONGEST}. Use fewer hostnames, countries or networks.`,
        ]
      : [],
  );

  return [...wrong, ...tooLong];
};
