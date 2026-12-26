interface Binding {
  readonly type: string;
  readonly value?: string;
}

type Bindings = Readonly<Record<string, Binding>>;

interface ProductionSettings {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
  readonly entrypoint: string;
  readonly workersDev: boolean;
  readonly previewUrls: boolean;
  readonly env: Bindings;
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

const envProblems = (env: Bindings, domains: ReadonlyArray<string>) => {
  const valueOf = (name: string): string | undefined => env[name]?.value;
  const isOurs = domains.some((domain) => valueOf("APP_ORIGIN") === `https://${domain}`);
  const sameAudience = valueOf("AUTH_AUDIENCE") === valueOf("AUTH_CLIENT_ID");

  return {
    APP_ORIGIN: isOurs ? "" : "must be https:// and the domain, with nothing after it",
    AUTH_ISSUER: isPublicHttps(valueOf("AUTH_ISSUER")) ? "" : "must be a real https address",
    AUTH_JWKS_URL: isPublicHttps(valueOf("AUTH_JWKS_URL")) ? "" : "must be a real https address",
    AUTH_AUDIENCE: sameAudience ? "must differ from AUTH_CLIENT_ID" : "",
    AUTH_CLIENT_SECRET:
      env["AUTH_CLIENT_SECRET"]?.type === "secret" ? "" : "must be a secret, with no value in Git",
  };
};

const ruleProblems = ({ env, ...worker }: ProductionSettings): ReadonlyArray<string> => {
  const { name, domains, entrypoint, workersDev, previewUrls } = worker;
  const wrongEnv = new Map(Object.entries(envProblems(env, domains)));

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

export const missingValues = (
  names: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> =>
  names.flatMap((name) =>
    isBlank(env[name])
      ? [`${name} has no value. Add it to the production environment on GitHub.`]
      : [],
  );
