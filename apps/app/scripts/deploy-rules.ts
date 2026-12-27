import {
  isBlank,
  isHostname,
  mailAddressProblem,
  paymentsProblem,
  SIGN_IN_NAMES,
  settingsProblems,
  signInProblems,
  stripeProblems,
} from "../src/server/app/settings-rules.ts";

interface Binding {
  readonly type: string;
  readonly value?: string;
}

type Bindings = Readonly<Record<string, Binding>>;

interface Export {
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
  readonly observability?: {
    readonly redactQueryString?: boolean;
    readonly traces?: Export;
    readonly logs?: Export;
  };
}

// Split, so that renaming the project does not change what this check looks for.
export const PLACEHOLDERS = [["example", "com"].join("."), ["lug", "sail"].join("")];

const ADDRESSES: ReadonlyArray<string> = ["AUTH_ISSUER", "AUTH_JWKS_URL"];

// The rules of the running app, and two that only the config can answer.
const signInBindingProblems = (env: Bindings): ReadonlyArray<readonly [string, string]> => {
  const { AUTH_CLIENT_SECRET: secret } = env;

  const values = Object.fromEntries(
    ["APP_ORIGIN", ...SIGN_IN_NAMES].map((name) => [
      name,
      env[name]?.type === "secret" ? "set later" : env[name]?.value,
    ]),
  );

  // The fake provider of the local modes lives on a .e2e host.
  const fake = ADDRESSES.filter(
    (name) =>
      URL.canParse(env[name]?.value ?? "") &&
      new URL(env[name]?.value ?? "").hostname.endsWith(".e2e"),
  );

  return [
    ...signInProblems(values),
    ...fake.map((name) => [name, "must be a real https address"] as const),
    ...(secret === undefined || secret.type === "secret"
      ? []
      : [["AUTH_CLIENT_SECRET", "must be a secret, with no value in Git"] as const]),
  ];
};

// The shape first, by the rule of the running app. Then whose address it is, which only the config knows.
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
  // All of the provider or none of it: a part that is left out would fail at the first sign-in.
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

const queryProblem = (observability: ProductionSettings["observability"]): string =>
  observability?.redactQueryString === true
    ? ""
    : "must be true, or the ID of a shared page stays in the traces and logs";

const ruleProblems = ({ env, ...worker }: ProductionSettings): ReadonlyArray<string> => {
  const { name, domains, entrypoint, workersDev, previewUrls, observability } = worker;
  const wrongEnv = envProblems(env, domains);

  const settings = [...new Set([...wrongEnv.keys(), ...Object.keys(env)])].map((key) => {
    const { type, value } = env[key] ?? { type: "text" };
    const wrong = type === "text" && isBlank(value) ? "is empty" : wrongEnv.get(key);

    return [`env.${key}`, wrong ?? ""] as const;
  });

  const checks = [
    ["name", isBlank(name) ? "is empty" : ""],
    [
      "domains",
      domains.length > 0 && domains.every(isHostname) ? "" : "must have at least one hostname",
    ],
    ["entrypoint", entrypoint === "./src/server/index.ts" ? "" : "must be ./src/server/index.ts"],
    ["workersDev", workersDev ? "must be false, so only the domain serves the app" : ""],
    ["previewUrls", previewUrls ? "must be false, so only the domain serves the app" : ""],
    ["observability.redactQueryString", queryProblem(observability)],
    ["observability.traces.destinations", exportProblem(observability?.traces)],
    ["observability.logs.destinations", exportProblem(observability?.logs)],
    ...settings,
  ] as const;

  return checks.flatMap(([setting, wrong]) =>
    wrong === "" ? [] : [`The production setting ${setting} ${wrong}.`],
  );
};

export const placeholderProblems = <Setting>(
  settings: Readonly<Record<string, Setting>>,
): ReadonlyArray<string> =>
  Object.entries(settings).flatMap(([name, value]) => {
    const found = JSON.stringify(value).toLowerCase();

    return PLACEHOLDERS.flatMap((placeholder) =>
      found.includes(placeholder)
        ? [`The production setting ${name} still has the placeholder "${placeholder}".`]
        : [],
    );
  });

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

const addressProblems = (setting: string, address: string): ReadonlyArray<string> => {
  const wrong = mailAddressProblem(address);

  return wrong === undefined
    ? placeholderProblems({ [setting]: address })
    : [`${setting} in settings.ts ${wrong}.`];
};

interface Addresses {
  readonly email: { readonly from: string; readonly replyTo: string | null } | null;
  readonly support: string | null;
}

// An app that writes mail and cannot send it fails in the background, where nobody looks.
export const emailProblems = (
  { email, support }: Addresses,
  mails: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  ...(email === null && mails.length > 0
    ? [`The app sends mail (${mails.join(", ")}), but EMAIL in settings.ts is null.`]
    : []),
  ...(email === null ? [] : addressProblems("EMAIL.from", email.from)),
  ...(email === null || email.replyTo === null
    ? []
    : addressProblems("EMAIL.replyTo", email.replyTo)),
  ...(support === null ? [] : addressProblems("SUPPORT_EMAIL", support)),
];

// The key and the secret come from the environment of the deploy, so their form is known only here.
export const stripeKeyProblems = (
  env: Bindings,
  values: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> => {
  if (!("STRIPE_SECRET_KEY" in env)) {
    return [];
  }

  const found = stripeProblems({
    APP_ORIGIN: env["APP_ORIGIN"]?.value,
    STRIPE_API: env["STRIPE_API"]?.value,
    STRIPE_SECRET_KEY: values["STRIPE_SECRET_KEY"],
    STRIPE_WEBHOOK_SECRET: values["STRIPE_WEBHOOK_SECRET"],
  });

  // missingValues says what to do about an empty one.
  return [...found].flatMap(([name, wrong]) => (wrong === "is empty" ? [] : [`${name} ${wrong}.`]));
};

interface Feature {
  readonly actions: ReadonlyArray<{
    readonly name: string;
    readonly allowed: string | ReadonlyArray<string>;
    readonly costs?: boolean;
    readonly price?: { readonly amount: number };
  }>;
}

// Only a public action: the gate asks for the check against bots nowhere else.
export const costProblems = (
  features: ReadonlyArray<Feature>,
  botCheck: boolean,
): ReadonlyArray<string> =>
  features.flatMap(({ actions }) =>
    actions.flatMap(({ name, allowed, costs }) =>
      allowed === "anyone" && costs === true && !botCheck
        ? [`The public action ${name} costs money, and BOT_CHECK in settings.ts is off.`]
        : [],
    ),
  );

export const priceProblems = (
  features: ReadonlyArray<Feature>,
  areOn: boolean,
): ReadonlyArray<string> => {
  const priced = features.flatMap(({ actions }) =>
    actions.flatMap(({ name, price }) => (price === undefined ? [] : [name])),
  );

  const wrong = paymentsProblem(areOn, priced);

  return wrong === undefined ? [] : [`PAYMENTS in settings.ts ${wrong}.`];
};
