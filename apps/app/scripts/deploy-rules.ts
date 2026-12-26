interface Binding {
  readonly type: string;
  readonly name?: string;
  readonly value?: string;
}

interface ProductionSettings {
  readonly name: string;
  readonly domains: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, Binding>>;
}

// Split, so that renaming the project does not change what this check looks for.
export const PLACEHOLDERS = [["example", "com"].join("."), ["lug", "sail"].join("")];

export const placeholderProblems = ({
  env,
  ...worker
}: ProductionSettings): ReadonlyArray<string> => {
  const settings = [
    ...Object.entries(worker),
    ...Object.entries(env).map(([name, binding]) => [`env.${name}`, binding] as const),
  ];

  return settings.flatMap(([name, value]) => {
    const text = JSON.stringify(value);

    return PLACEHOLDERS.flatMap((placeholder) =>
      text.includes(placeholder)
        ? [`The production setting ${name} still has the placeholder "${placeholder}".`]
        : [],
    );
  });
};

export const secretNames = ({ env }: ProductionSettings): ReadonlyArray<string> =>
  Object.entries(env).flatMap(([name, { type }]) => (type === "secret" ? [name] : []));

export const missingValues = (
  names: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> =>
  names.flatMap((name) =>
    (env[name] ?? "") === ""
      ? [`${name} has no value. Add it to the production environment on GitHub.`]
      : [],
  );
