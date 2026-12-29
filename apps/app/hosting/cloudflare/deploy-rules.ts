import { placeholderProblems } from "../../scripts/placeholders.ts";
import type { SIGN_IN } from "../../settings.ts";
import { isBlank, settingsProblems, signInProblems } from "../../src/server/app/settings-rules.ts";
import { isHostname } from "../addresses.ts";

interface Binding {
  readonly type: string;
  readonly value?: string;
}

type Bindings = Readonly<Record<string, Binding>>;

interface Switch {
  readonly enabled?: boolean | undefined;
}

interface Export extends Switch {
  readonly persist?: boolean | undefined;
  readonly destinations?: ReadonlyArray<string> | undefined;
}

interface ProductionSettings {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
  readonly entrypoint: string;
  readonly workersDev: boolean;
  readonly previewUrls: boolean;
  readonly env: Bindings;
  readonly observability?: Switch & {
    readonly issues?: Switch | undefined;
    readonly redactQueryString?: boolean;
    readonly traces?: Export & { readonly headSamplingRate?: number };
    readonly logs?: Export;
  };
}

const ENTRY = "./hosting/cloudflare/entry.ts";

const SIGN_IN_NAMES = ["AUTH_PROVIDERS", "AUTH_CLIENT_SECRET"] as const;

const signInBindingProblems = (env: Bindings): ReadonlyArray<readonly [string, string]> => {
  const { AUTH_CLIENT_SECRET: secret } = env;

  const values = Object.fromEntries(
    ["APP_ORIGIN", ...SIGN_IN_NAMES].map((name) => [
      name,
      env[name]?.type === "secret" ? "set later" : env[name]?.value,
    ]),
  );

  return [
    ...signInProblems(values, "deploy"),
    ...(secret === undefined || secret.type === "secret"
      ? []
      : [["AUTH_CLIENT_SECRET", "must be a secret, with no value in Git"] as const]),
  ];
};

const originProblem = (env: Bindings, domains: ReadonlyArray<string>): string => {
  const origin = env["APP_ORIGIN"]?.value;

  const wrong = settingsProblems(
    { APP_ORIGIN: origin },
    { signIn: false, botCheck: false, email: false, payments: false },
  );

  const isOurs = domains.some((domain) => origin === `https://${domain}`);

  return (
    wrong.get("APP_ORIGIN") ??
    (isOurs ? "" : "must be https:// and the domain, with nothing after it")
  );
};

const envProblems = (env: Bindings, domains: ReadonlyArray<string>) => {
  // With only one of them, the first sign-in would fail.
  const signIn = SIGN_IN_NAMES.some((name) => name in env) ? signInBindingProblems(env) : [];

  return new Map([...signIn, ["APP_ORIGIN", originProblem(env, domains)]]);
};

const exportProblem = ({ destinations, persist }: Export = {}): string => {
  if (destinations === undefined) {
    return persist === false ? "must have a name, because persist is false" : "";
  }

  if (destinations.length === 0 || destinations.some(isBlank)) {
    return "must name its destinations, or be null to send nothing";
  }

  return new Set(destinations.map((name) => name.trim())).size < destinations.length
    ? "must name each destination one time"
    : "";
};

// Without a rate, Cloudflare keeps every trace.
const rateProblem = (rate: number | undefined): string =>
  rate !== undefined && Number.isFinite(rate) && rate >= 0 && rate <= 1
    ? ""
    : "must be a number from 0 to 1";

const queryProblem = (observability: ProductionSettings["observability"]): string =>
  observability?.redactQueryString === true
    ? ""
    : "must be true, or the ID of a shared page stays in the traces and logs";

const observabilityProblems = (observability: ProductionSettings["observability"] = {}) => {
  const { enabled, issues, logs, traces } = observability;
  const noLogs = "must be true, or no log says what went wrong";

  return [
    ["observability.enabled", enabled === true ? "" : noLogs],
    // `enabled` above is short for this one, so the two may not disagree.
    ["observability.logs.enabled", logs?.enabled === false ? noLogs : ""],
    [
      "observability.issues.enabled",
      issues?.enabled === true ? "" : "must be true, or no alert tells you about a failure",
    ],
    ["observability.redactQueryString", queryProblem(observability)],
    ["observability.traces.headSamplingRate", rateProblem(traces?.headSamplingRate)],
    ["observability.traces.destinations", exportProblem(traces)],
    ["observability.logs.destinations", exportProblem(logs)],
  ] as const;
};

const ruleProblems = ({ env, ...worker }: ProductionSettings): ReadonlyArray<string> => {
  const { name, domains, entrypoint, workersDev, previewUrls, observability } = worker;
  const wrongEnv = envProblems(env, domains);

  const settings = [...new Set([...wrongEnv.keys(), ...Object.keys(env)])].map((key) => {
    const binding = env[key];

    const wrong =
      binding?.type === "text" && isBlank(binding.value) ? "is empty" : wrongEnv.get(key);

    return [`env.${key}`, wrong ?? ""] as const;
  });

  const checks = [
    ["name", isBlank(name) ? "is empty" : ""],
    [
      "domains",
      domains.length > 0 && domains.every(isHostname) ? "" : "must have at least one hostname",
    ],
    ["entrypoint", entrypoint === ENTRY ? "" : `must be ${ENTRY}`],
    ["workersDev", workersDev ? "must be false, so only the domain serves the app" : ""],
    ["previewUrls", previewUrls ? "must be false, so only the domain serves the app" : ""],
    ...observabilityProblems(observability),
    ...settings,
  ] as const;

  return checks.flatMap(([setting, wrong]) =>
    wrong === "" ? [] : [`The production setting ${setting} ${wrong}.`],
  );
};

export const settingProblems = (settings: ProductionSettings): ReadonlyArray<string> => {
  const { env, ...worker } = settings;

  const bindings = Object.fromEntries(
    Object.entries(env).map(([name, binding]) => [`env.${name}`, binding]),
  );

  return [
    ...ruleProblems(settings),
    ...placeholderProblems({ ...worker }),
    ...placeholderProblems(bindings),
  ];
};

const CHEAP_TRACE_RATE = 0.1;

export const settingNotes = (
  providers: typeof SIGN_IN,
  traceRate: number,
): ReadonlyArray<string> => [
  ...(providers ?? []).flatMap(({ issuer, scopes }) =>
    scopes === null ? [`Scopes are off for ${issuer}: each of its tokens may write.`] : [],
  ),
  ...(traceRate > CHEAP_TRACE_RATE
    ? [
        `TRACE_SAMPLE_RATE is ${traceRate}, above ${CHEAP_TRACE_RATE}: traces are billed by volume, and no spending limit covers them.`,
      ]
    : []),
];

export const secretNames = (env: Bindings): ReadonlyArray<string> =>
  Object.entries(env).flatMap(([name, { type }]) => (type === "secret" ? [name] : []));

// Only what the config declares, so an old secret of a setting that is off stays behind.
export const secretValues = (
  env: Bindings,
  values: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> =>
  Object.fromEntries(secretNames(env).map((name) => [name, values[name] ?? ""]));

export const missingValues = (
  names: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> =>
  names.flatMap((name) =>
    isBlank(env[name])
      ? [`${name} has no value. Add it to the production environment on GitHub.`]
      : [],
  );

export const stripeKeyProblems = (
  env: Bindings,
  values: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> => {
  if (!("STRIPE_SECRET_KEY" in env)) {
    return [];
  }

  const found = settingsProblems(
    {
      APP_ORIGIN: env["APP_ORIGIN"]?.value,
      STRIPE_API: env["STRIPE_API"]?.value,
      STRIPE_SECRET_KEY: values["STRIPE_SECRET_KEY"],
      STRIPE_WEBHOOK_SECRET: values["STRIPE_WEBHOOK_SECRET"],
    },
    { signIn: false, botCheck: false, email: false, payments: true },
  );

  // settingProblems checks the origin, and missingValues says what to do about an empty one.
  return [...found].flatMap(([name, wrong]) =>
    name === "APP_ORIGIN" || wrong === "is empty" ? [] : [`${name} ${wrong}.`],
  );
};
