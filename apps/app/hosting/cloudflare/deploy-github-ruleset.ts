import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { Option, Schema } from "effect";

import { projectRoot } from "./github.ts";
import { Stop } from "./stop.ts";

const FILE = ".github/rulesets/main.json";

const BypassActor = Schema.Struct({
  actor_id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  actor_type: Schema.String,
  bypass_mode: Schema.optionalKey(Schema.String),
});

const Rule = Schema.Struct({
  type: Schema.String,
  parameters: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});

const Ruleset = Schema.Struct({
  name: Schema.String,
  target: Schema.optionalKey(Schema.String),
  enforcement: Schema.String,
  conditions: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        ref_name: Schema.optionalKey(
          Schema.Struct({
            include: Schema.Array(Schema.String),
            exclude: Schema.Array(Schema.String),
          }),
        ),
      }),
    ),
  ),
  rules: Schema.Array(Rule),
  bypass_actors: Schema.Array(BypassActor),
});

type Ruleset = typeof Ruleset.Type;

// Fails without `bypass_actors`. GitHub leaves them out for a login that may not write the ruleset, and that
// must never look like "nobody".
export const decodeRuleset = Schema.decodeUnknownOption(Schema.fromJsonString(Ruleset));

const Fields = Schema.Record(Schema.String, Schema.Json);

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Fields));

const decodeWanted = Schema.decodeUnknownOption(Ruleset);

export interface Wanted {
  readonly ruleset: Ruleset;
  // All that the file says, for GitHub.
  readonly body: Readonly<Record<string, Schema.Json>>;
}

// The ruleset that the project wants.
export const readWanted = async (): Promise<Wanted> => {
  const text = await readFile(join(await projectRoot(), FILE), "utf8").catch(() => {
    throw new Stop(`${FILE} is not there. It holds the rules for main.`);
  });

  return Option.getOrThrowWith(
    Option.flatMap(decodeBody(text), (file) => {
      // Named also when nobody may bypass, so that GitHub does not keep the ones that it has.
      const body = { bypass_actors: [], ...file };

      return Option.map(decodeWanted(body), (ruleset) => ({ ruleset, body }));
    }),
    () => new Stop(`${FILE} is no ruleset that this command can read.`),
  );
};

const hasFields = Schema.is(Fields);

// The same text for the same value: a list is a set here, and null is the same as not there.
const textOf = (value: Schema.Json): string => {
  if (Array.isArray(value)) {
    return `[${value.map(textOf).toSorted().join()}]`;
  }

  if (hasFields(value)) {
    const fields = Object.entries(value).flatMap(([name, field]) =>
      field === null ? [] : [`${JSON.stringify(name)}:${textOf(field)}`],
    );

    return `{${fields.toSorted().join()}}`;
  }

  return JSON.stringify(value);
};

const describeActor = ({
  actor_type: type,
  actor_id: id,
  bypass_mode: mode = "always",
}: typeof BypassActor.Type): string => {
  // GitHub ignores the ID of these two, and may give back another one.
  const hasId = type !== "OrganizationAdmin" && type !== "DeployKey";

  return [type, ...(hasId ? [id ?? "with no ID"] : []), `(${mode})`].join(" ");
};

// GitHub adds parameters of its own to a rule, and those do not count. This one does: a person who turned it on
// made the rule weaker.
const WEAKER = "do_not_enforce_on_create";

const isSameRule = (wanted: typeof Rule.Type, live: typeof Rule.Type): boolean => {
  const parameters: typeof Fields.Type = { [WEAKER]: false, ...live.parameters };

  return Object.entries({ [WEAKER]: false, ...wanted.parameters }).every(
    ([name, value]) => textOf(value) === textOf(parameters[name] ?? null),
  );
};

const compareLists = (
  what: string,
  wanted: ReadonlyArray<string>,
  live: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  ...live.flatMap((item) => (wanted.includes(item) ? [] : [`${what} ${item} will be removed`])),
  ...wanted.flatMap((item) => (live.includes(item) ? [] : [`${what} ${item} will be added`])),
];

const compareRules = (wanted: Ruleset, live: Ruleset): ReadonlyArray<string> => [
  ...compareLists(
    "the rule",
    wanted.rules.map(({ type }) => type),
    live.rules.map(({ type }) => type),
  ),
  ...wanted.rules.flatMap((rule) => {
    const drifted = live.rules.some(
      (other) => other.type === rule.type && !isSameRule(rule, other),
    );

    return drifted ? [`the rule ${rule.type} will be as in ${FILE} again`] : [];
  }),
];

const compareTexts = (what: string, wanted: string, live: string): ReadonlyArray<string> =>
  wanted === live ? [] : [`${what} ${live} becomes ${wanted}`];

const refsOf = ({ conditions }: Ruleset) => conditions?.ref_name ?? { include: [], exclude: [] };

// What a write would change, as lines for the person. None when the live ruleset is as the file says.
export const compareRulesets = (
  wanted: Ruleset,
  live: Ruleset | undefined,
): ReadonlyArray<string> =>
  live === undefined
    ? [`it will be made from ${FILE}`]
    : [
        ...compareTexts("the target", wanted.target ?? "branch", live.target ?? "branch"),
        ...compareTexts("the enforcement", wanted.enforcement, live.enforcement),
        ...compareLists("the branch", refsOf(wanted).include, refsOf(live).include),
        ...compareLists("the exception for", refsOf(wanted).exclude, refsOf(live).exclude),
        ...compareLists(
          "the bypass actor",
          wanted.bypass_actors.map(describeActor),
          live.bypass_actors.map(describeActor),
        ),
        ...compareRules(wanted, live),
      ];
