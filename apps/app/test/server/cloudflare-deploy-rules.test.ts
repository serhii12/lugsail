import type { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig, { observabilityWith } from "../../cloudflare.config.ts";
import {
  missingValues,
  secretNames,
  settingNotes,
  settingProblems,
} from "../../hosting/cloudflare/deploy-rules.ts";
import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SIGN_IN, type SignInProvider } from "../../settings.ts";

const [DOMAIN = "", PROJECT = ""] = PLACEHOLDERS;

const text = (value: string) => ({ type: "text", value });

const PROVIDER: SignInProvider = {
  issuer: "https://login.harbor.example/",
  jwksUrl: "https://login.harbor.example/keys",
  audience: "harbor-api",
  clientId: "harbor",
  idTokenAlgorithm: "RS256",
  registration: "open",
  scopes: { read: "read", write: "write" },
};

const SECOND = {
  ...PROVIDER,
  issuer: "https://login.quay.example/",
  jwksUrl: "https://login.quay.example/keys",
  registration: "linked",
};

const ENV = {
  APP_ORIGIN: text("https://harbor.example"),
  AUTH_PROVIDERS: text(JSON.stringify([PROVIDER, SECOND])),
  AUTH_CLIENT_SECRET: { type: "secret" },
};

const FINISHED = {
  name: "harbor",
  domains: ["harbor.example"],
  entrypoint: "./hosting/cloudflare/entry.ts",
  workersDev: false,
  previewUrls: false,
  env: ENV,
  observability: { enabled: true, issues: { enabled: true }, redactQueryString: true },
};

const withEnv = (env: Partial<Record<keyof typeof ENV, { type: string; value?: string }>>) => ({
  ...FINISHED,
  env: { ...ENV, ...env },
});

type Changes = Readonly<Record<string, Schema.Json | undefined>>;

// Each place in the list gets the same mistake once, because a check of the first one is not enough.
const withProviders = (first: Changes, second: Changes = {}) =>
  withEnv({
    AUTH_PROVIDERS: text(
      JSON.stringify([
        { ...PROVIDER, ...first },
        { ...SECOND, ...second },
      ]),
    ),
  });

describe("the production settings", () => {
  it("keep the query string, which holds the ID of a shared page, out of traces and logs", () => {
    const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

    expect(settingProblems(worker).join("\n")).not.toContain("redactQueryString");
  });

  // The browser tests get a higher limit. `cf` takes no Worker with a space in its name.
  it("keep their request limits, and only a mode that nobody can deploy has higher ones", () => {
    const [live, e2e] = (["production", "e2e"] as const).map(
      (mode) => cloudflareConfig({ mode, isPreview: false }).worker,
    );

    expect(live?.env).toMatchObject({
      API_LIMITER: { simple: { limit: 120, period: 60 } },
      IP_LIMITER: { simple: { limit: 600, period: 60 } },
      AUTH_LIMITER: { simple: { limit: 20, period: 60 } },
    });
    expect(e2e?.name).toContain(" ");
    expect(e2e).toMatchObject({ domains: [], workersDev: false, previewUrls: false });
  });

  it("pass when they are finished", () => {
    expect(settingProblems(FINISHED)).toEqual([]);
  });

  it.each([
    ["an empty name", { ...FINISHED, name: " " }, "name"],
    ["no domain", { ...FINISHED, domains: [] }, "domains"],
    ["a domain with a path", { ...FINISHED, domains: ["harbor.example/app"] }, "domains"],
    ["a public workers.dev address", { ...FINISHED, workersDev: true }, "workersDev"],
    ["public preview addresses", { ...FINISHED, previewUrls: true }, "previewUrls"],
    [
      "addresses that keep their query string in the traces",
      { ...FINISHED, observability: { redactQueryString: false } },
      "observability.redactQueryString",
    ],
    [
      "the entry of the local modes",
      { ...FINISHED, entrypoint: "./hosting/cloudflare/e2e-entry.ts" },
      "entrypoint",
    ],
    ["an http origin", withEnv({ APP_ORIGIN: text("http://harbor.example") }), "env.APP_ORIGIN"],
    ["another origin", withEnv({ APP_ORIGIN: text("https://other.example") }), "env.APP_ORIGIN"],
    [
      "a slash after it",
      withEnv({ APP_ORIGIN: text("https://harbor.example/") }),
      "env.APP_ORIGIN",
    ],
    ["no address as origin", withEnv({ APP_ORIGIN: text("not-a-url") }), "env.APP_ORIGIN"],
    [
      "a client secret in Git",
      withEnv({ AUTH_CLIENT_SECRET: text("abc") }),
      "env.AUTH_CLIENT_SECRET",
    ],
  ])("fail with %s", (_name, settings, setting) => {
    expect(settingProblems(settings).join("\n")).toContain(`The production setting ${setting} `);
  });
});

const only = (registration: string) =>
  settingProblems(
    withEnv({ AUTH_PROVIDERS: text(JSON.stringify([{ ...PROVIDER, registration }])) }),
  );

describe("each provider of the list", () => {
  it.each([
    ["the fake issuer", { issuer: "https://idp.e2e/" }, "issuer"],
    ["an http issuer", { issuer: "http://login.example/" }, "issuer"],
    ["an issuer with a query", { issuer: "https://login.example/?a=b" }, "issuer"],
    ["an issuer with a fragment", { issuer: "https://login.example/#a" }, "issuer"],
    ["an issuer after a space", { issuer: " https://login.example/" }, "issuer"],
    ["no issuer", { issuer: undefined }, "issuer"],
    ["no key address", { jwksUrl: "" }, "jwksUrl"],
    ["an http key address", { jwksUrl: "http://login.example/keys" }, "jwksUrl"],
    ["a fake key address", { jwksUrl: "https://idp.e2e/x" }, "jwksUrl"],
    ["a blank algorithm", { idTokenAlgorithm: "  " }, "idTokenAlgorithm"],
    ["an algorithm that is a shared secret", { idTokenAlgorithm: "HS256" }, "idTokenAlgorithm"],
    ["the client ID as audience", { audience: "harbor" }, "audience"],
    ["no audience", { audience: undefined }, "audience"],
    ["no client ID", { clientId: undefined }, "clientId"],
    ["the MCP door as client ID", { clientId: "https://harbor.example/mcp" }, "clientId"],
    ["an unknown way in", { registration: "closed" }, "registration"],
    ["a field that it does not have", { secret: "x" }, "secret"],
    ["a field that every object has", { valueOf: "x" }, "valueOf"],
    ["a blank scope", { scopes: { read: "read", write: "" } }, "scopes"],
  ])("fails with %s", (_name, change, field) => {
    const wrong = [withProviders(change), withProviders({}, change)].map((settings) =>
      settingProblems(settings).map((problem) => problem.split(" ")[3]),
    );

    expect(wrong).toEqual([[`env.AUTH_PROVIDERS[0].${field}`], [`env.AUTH_PROVIDERS[1].${field}`]]);
  });

  it.each([
    ["the same", PROVIDER.issuer],
    ["the same with no last slash", "https://login.harbor.example"],
    ["the same in upper case", "https://LOGIN.harbor.example/"],
  ])("fails with an issuer that is %s as another one", (_name, issuer) => {
    expect(settingProblems(withProviders({}, { issuer }))).toEqual([
      "The production setting env.AUTH_PROVIDERS[1].issuer is the issuer of another provider too.",
    ]);
  });

  it.each(["{}", "[]", "[1]", "not JSON", '[{"issuer":1}]'])("fails when they are %s", (list) => {
    expect(settingProblems(withEnv({ AUTH_PROVIDERS: text(list) }))).toEqual([
      "The production setting env.AUTH_PROVIDERS must be a list of providers, with texts as values.",
    ]);
  });

  it("may name its scopes in its own way, or turn them off, which the deploy says", () => {
    const named = { ...PROVIDER, scopes: { read: "api/read", write: "https://api.example/w" } };
    const off = { ...PROVIDER, scopes: null };

    expect([named, off].map((change) => settingProblems(withProviders(change)))).toEqual([[], []]);
    expect(settingNotes([named, off])).toEqual([
      "Scopes are off for https://login.harbor.example/: each of its tokens may write.",
    ]);
    expect(settingNotes(null)).toEqual([]);
  });

  it("lets new people in at the only one", () => {
    expect([only("open"), only("linked")]).toEqual([
      [],
      [
        "The production setting env.AUTH_PROVIDERS[0].registration must be open when there is no other provider.",
      ],
    ]);
  });
});

it.each(["not-a-url", "harbor.example:443"])("says what an origin must look like, not %s", (at) => {
  expect(settingProblems(withEnv({ APP_ORIGIN: text(at) }))).toEqual([
    "The production setting env.APP_ORIGIN must be an https origin with no path, such as https://app.example.com.",
  ]);
});

describe("a blank setting", () => {
  const names = Object.keys(ENV).filter((name) => name !== "AUTH_CLIENT_SECRET");

  it.each(names)("%s is wrong when it is empty or only spaces", (name) => {
    const { [name]: _gone, ...rest }: Record<string, { type: string; value?: string }> = ENV;

    for (const env of [
      { ...rest, [name]: text("") },
      { ...rest, [name]: text(" \n") },
    ]) {
      expect(settingProblems({ ...FINISHED, env })).toContain(
        `The production setting env.${name} is empty.`,
      );
    }
  });

  it("counts a missing list of providers as blank", () => {
    const { AUTH_PROVIDERS: _gone, ...env } = ENV;

    expect(settingProblems({ ...FINISHED, env })).toEqual([
      "The production setting env.AUTH_PROVIDERS is empty.",
    ]);
  });
});

const SIGN_IN_NAMES = ["AUTH_PROVIDERS", "AUTH_CLIENT_SECRET"] as const;

const without = (...names: ReadonlyArray<string>) => ({
  ...FINISHED,
  env: Object.fromEntries(Object.entries(ENV).filter(([name]) => !names.includes(name))),
});

describe("the sign-in provider", () => {
  it("may be left out, and then needs no secret", () => {
    const off = without(...SIGN_IN_NAMES);

    expect(settingProblems(off)).toEqual([]);
    expect(secretNames(off.env)).toEqual([]);
  });

  it.each(SIGN_IN_NAMES)("fails without %s", (name) => {
    expect(settingProblems(without(name)).join("\n")).toContain(`setting env.${name} `);
  });

  it.each(SIGN_IN_NAMES)("fails with only %s", (name) => {
    const others = SIGN_IN_NAMES.filter((other) => other !== name);

    expect(settingProblems(without(...others)).length).toBeGreaterThanOrEqual(others.length);
  });
});

const exporting = (traces?: ReadonlyArray<string>, logs?: ReadonlyArray<string>) =>
  settingProblems({
    ...FINISHED,
    observability: {
      ...FINISHED.observability,
      traces: { destinations: traces },
      logs: { destinations: logs },
    },
  });

describe("the export of traces and logs", () => {
  it("may be off, for both or for one, or on", () => {
    expect([exporting(), exporting(["a"]), exporting(["a"], ["b", "c"])]).toEqual([[], [], []]);
  });

  it("fails when it is on with no destination, or with a blank one", () => {
    const wrong = "must name its destinations, or be null to send nothing";

    expect(exporting([], ["b", " "])).toEqual([
      `The production setting observability.traces.destinations ${wrong}.`,
      `The production setting observability.logs.destinations ${wrong}.`,
    ]);
  });
});

describe("where the traces and logs go", () => {
  it("is what settings.ts says for each", () => {
    expect(observabilityWith({ traces: ["my-traces"], logs: ["my-logs"] })).toMatchObject({
      traces: { destinations: ["my-traces"] },
      logs: { destinations: ["my-logs"] },
    });
  });

  it("may not be nowhere, and may not be one destination two times", () => {
    const observability = {
      ...FINISHED.observability,
      traces: { persist: false },
      logs: { destinations: ["a", " a"] },
    };

    expect(settingProblems({ ...FINISHED, observability })).toEqual([
      "The production setting observability.traces.destinations must have a name, because persist is false.",
      "The production setting observability.logs.destinations must name each destination one time.",
    ]);
  });
});

describe("placeholders", () => {
  it("are found in every setting and in any letter case", () => {
    const second = { ...SECOND, issuer: `https://auth.${DOMAIN.toUpperCase()}/` };

    const problems = settingProblems({
      ...withEnv({
        APP_ORIGIN: text(`https://App.${DOMAIN}`),
        AUTH_PROVIDERS: text(JSON.stringify([PROVIDER, second])),
      }),
      name: PROJECT,
      domains: [`App.${DOMAIN}`],
    });

    expect(problems.filter((problem) => problem.includes("placeholder"))).toEqual([
      `The production setting name still has the placeholder "${PROJECT}".`,
      `The production setting domains still has the placeholder "${DOMAIN}".`,
      `The production setting env.APP_ORIGIN still has the placeholder "${DOMAIN}".`,
      `The production setting env.AUTH_PROVIDERS still has the placeholder "${DOMAIN}".`,
    ]);
  });
});

describe("secrets", () => {
  it("are the ones that the Worker declares", () => {
    expect(secretNames(ENV)).toEqual(["AUTH_CLIENT_SECRET"]);
    expect(
      secretNames(cloudflareConfig({ mode: "production", isPreview: false }).worker.env),
    ).toEqual([
      ...(SIGN_IN === null ? [] : ["AUTH_CLIENT_SECRET"]),
      ...(BOT_CHECK ? ["TURNSTILE_SECRET_KEY"] : []),
      ...(EMAIL === null ? [] : ["RESEND_API_KEY"]),
      ...(PAYMENTS === null ? [] : ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]),
    ]);
  });

  it("need a value that is more than spaces, and no value is printed", () => {
    const env = { EMPTY: "", BLANK: " \n", SET: "hunter2" };
    const problems = missingValues(["EMPTY", "BLANK", "SET", "NONE"], env);

    expect(problems).toEqual(
      ["EMPTY", "BLANK", "NONE"].map(
        (name) => `${name} has no value. Add it to the production environment on GitHub.`,
      ),
    );
  });
});
