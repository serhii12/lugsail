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

const isBlank = (value: string | undefined): boolean => (value ?? "").trim() === "";

const isHostname = (value: string): boolean =>
  URL.canParse(`https://${value}`) && new URL(`https://${value}`).hostname === value.toLowerCase();

// The fake provider of the local modes lives on a .e2e host.
const isPublicHttps = (value = ""): boolean =>
  URL.canParse(value) &&
  new URL(value).protocol === "https:" &&
  !new URL(value).hostname.endsWith(".e2e");

type Rule = (binding: Binding | undefined, env: Bindings) => string;

const mustBeHttps: Rule = (binding) =>
  isPublicHttps(binding?.value) ? "" : "must be a real https address";

// What is wrong with a value that is there. A blank or missing one is empty for every setting.
const SIGN_IN_RULES: ReadonlyMap<string, Rule> = new Map<string, Rule>([
  ["AUTH_ISSUER", mustBeHttps],
  ["AUTH_JWKS_URL", mustBeHttps],
  ["AUTH_CLIENT_ID", () => ""],
  ["AUTH_ID_TOKEN_ALG", () => ""],
  [
    "AUTH_AUDIENCE",
    (binding, env) =>
      binding?.value === env["AUTH_CLIENT_ID"]?.value ? "must differ from AUTH_CLIENT_ID" : "",
  ],
  [
    "AUTH_CLIENT_SECRET",
    (binding) => (binding?.type === "secret" ? "" : "must be a secret, with no value in Git"),
  ],
]);

const envProblems = (env: Bindings, domains: ReadonlyArray<string>) => {
  const isOurs = domains.some((domain) => env["APP_ORIGIN"]?.value === `https://${domain}`);

  // All of the provider or none of it: a part that is left out would fail at the first sign-in.
  const signIn = [...SIGN_IN_RULES.keys()].some((name) => name in env) ? [...SIGN_IN_RULES] : [];

  return new Map([
    ["APP_ORIGIN", isOurs ? "" : "must be https:// and the domain, with nothing after it"],
    ...signIn.map(([name, rule]) => [name, rule(env[name], env)] as const),
  ]);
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
  const host = /^[^\s@,;:<>"]+@([^\s@,;:<>"]+)$/u.exec(address)?.[1] ?? "";

  return host.includes(".") && isHostname(host)
    ? placeholderProblems({ [setting]: address })
    : [
        `${setting} in settings.ts must be one address and no name, such as hello@mail.harbor.example.`,
      ];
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
