interface Feature {
  readonly actions: ReadonlyArray<{
    readonly name: string;
    readonly allowed: string | ReadonlyArray<string>;
    readonly costs?: boolean;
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
