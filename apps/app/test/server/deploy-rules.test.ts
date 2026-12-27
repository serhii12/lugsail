import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig, { observabilityWith } from "../../cloudflare.config.ts";
import {
  costProblems,
  emailProblems,
  missingValues,
  PLACEHOLDERS,
  secretNames,
  settingProblems,
} from "../../scripts/deploy-rules.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SIGN_IN } from "../../settings.ts";

const [DOMAIN = "", PROJECT = ""] = PLACEHOLDERS;

const text = (value: string) => ({ type: "text", value });

const ENV = {
  APP_ORIGIN: text("https://harbor.example"),
  AUTH_ISSUER: text("https://login.harbor.example/"),
  AUTH_JWKS_URL: text("https://login.harbor.example/keys"),
  AUTH_AUDIENCE: text("harbor-api"),
  AUTH_CLIENT_ID: text("harbor"),
  AUTH_ID_TOKEN_ALG: text("RS256"),
  AUTH_CLIENT_SECRET: { type: "secret" },
};

const FINISHED = {
  name: "harbor",
  domains: ["harbor.example"],
  entrypoint: "./src/server/index.ts",
  workersDev: false,
  previewUrls: false,
  env: ENV,
  observability: { redactQueryString: true },
};

const withEnv = (env: Partial<Record<keyof typeof ENV, { type: string; value?: string }>>) => ({
  ...FINISHED,
  env: { ...ENV, ...env },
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
      { ...FINISHED, entrypoint: "./src/server/e2e/entry.ts" },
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
    ["the fake issuer", withEnv({ AUTH_ISSUER: text("https://idp.e2e/") }), "env.AUTH_ISSUER"],
    ["an http issuer", withEnv({ AUTH_ISSUER: text("http://login.example/") }), "env.AUTH_ISSUER"],
    ["no key address", withEnv({ AUTH_JWKS_URL: text("") }), "env.AUTH_JWKS_URL"],
    [
      "a fake key address",
      withEnv({ AUTH_JWKS_URL: text("https://idp.e2e/x") }),
      "env.AUTH_JWKS_URL",
    ],
    ["a blank algorithm", withEnv({ AUTH_ID_TOKEN_ALG: text("  ") }), "env.AUTH_ID_TOKEN_ALG"],
    ["the client ID as audience", withEnv({ AUTH_AUDIENCE: text("harbor") }), "env.AUTH_AUDIENCE"],
    [
      "a client secret in Git",
      withEnv({ AUTH_CLIENT_SECRET: text("abc") }),
      "env.AUTH_CLIENT_SECRET",
    ],
  ])("fail with %s", (_name, settings, setting) => {
    expect(settingProblems(settings).join("\n")).toContain(`The production setting ${setting} `);
  });
});

it("says what an origin must look like", () => {
  expect(settingProblems(withEnv({ APP_ORIGIN: text("not-a-url") }))).toEqual([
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

  it("counts a missing audience as blank", () => {
    const { AUTH_AUDIENCE: _gone, ...env } = ENV;

    expect(settingProblems({ ...FINISHED, env })).toEqual([
      "The production setting env.AUTH_AUDIENCE is empty.",
    ]);
  });
});

const SIGN_IN_NAMES = [
  "AUTH_ISSUER",
  "AUTH_JWKS_URL",
  "AUTH_AUDIENCE",
  "AUTH_CLIENT_ID",
  "AUTH_ID_TOKEN_ALG",
  "AUTH_CLIENT_SECRET",
] as const;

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

describe("the addresses of the app", () => {
  const FROM = "hello@mail.harbor.example";
  const email = { from: FROM, replyTo: null };

  it.each([
    ["no sender for an app that sends mail", { email: null, support: null }, "EMAIL"],
    [
      "a sender with the placeholder",
      { email: { ...email, from: `a@${DOMAIN}` }, support: null },
      "EMAIL.from",
    ],
    [
      "a name before the sender",
      { email: { ...email, from: `Harbor <${FROM}>` }, support: null },
      "EMAIL.from",
    ],
    [
      "a reply address that is none",
      { email: { ...email, replyTo: "help" }, support: null },
      "EMAIL.replyTo",
    ],
    [
      "a support address with the placeholder",
      { email, support: `help@${DOMAIN}` },
      "SUPPORT_EMAIL",
    ],
  ])("fail with %s", (_name, addresses, setting) => {
    const problems = emailProblems(addresses, ["report_ready"]);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(setting);
  });

  it("pass with only a sender, and with none when nothing sends mail", () => {
    expect(emailProblems({ email, support: null }, ["report_ready"])).toEqual([]);
    expect(emailProblems({ email: null, support: null }, [])).toEqual([]);
  });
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
      redactQueryString: true,
      traces: { persist: false },
      logs: { destinations: ["a", " a"] },
    };

    expect(settingProblems({ ...FINISHED, observability })).toEqual([
      "The production setting observability.traces.destinations must have a name, because persist is false.",
      "The production setting observability.logs.destinations must name each destination one time.",
    ]);
  });
});

describe("a public action that costs money", () => {
  const features = [
    {
      actions: [
        { name: "make_result", allowed: "anyone", costs: true },
        { name: "read_result", allowed: "anyone" },
        { name: "make_report", allowed: "signed-in", costs: true },
      ],
    },
  ];

  it("may not go live with the check against bots off", () => {
    expect(costProblems(features, false)).toEqual([
      "The public action make_result costs money, and BOT_CHECK in settings.ts is off.",
    ]);
    expect(costProblems(features, true)).toEqual([]);
  });
});

describe("placeholders", () => {
  it("are found in every setting and in any letter case", () => {
    const problems = settingProblems({
      ...withEnv({
        APP_ORIGIN: text(`https://App.${DOMAIN}`),
        AUTH_ISSUER: text(`https://auth.${DOMAIN.toUpperCase()}/`),
      }),
      name: PROJECT,
      domains: [`App.${DOMAIN}`],
    });

    expect(problems.filter((problem) => problem.includes("placeholder"))).toEqual([
      `The production setting name still has the placeholder "${PROJECT}".`,
      `The production setting domains still has the placeholder "${DOMAIN}".`,
      `The production setting env.APP_ORIGIN still has the placeholder "${DOMAIN}".`,
      `The production setting env.AUTH_ISSUER still has the placeholder "${DOMAIN}".`,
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
