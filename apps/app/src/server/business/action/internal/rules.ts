import { Result, Schema } from "effect";

import type { Action } from "../action.ts";

const NAME = /^[a-z]+(?:_[a-z0-9]+)+$/u;
const ONE_SENTENCE = /^(?!.*[.!?]\s).*[^\s.!?]\.$/u;
const MAX_SENTENCE = 200;
const SECRET = /password|passphrase|secret|token|apikey|privatekey|credential/u;

// The parts of JSON Schema that can hold or limit a value.
interface Node {
  readonly $ref?: string;
  readonly type?: string;
  readonly enum?: ReadonlyArray<Schema.Json>;
  readonly maxLength?: number;
  readonly maxItems?: number;
  readonly maxProperties?: number;
  readonly properties?: Readonly<Record<string, Node>>;
  readonly patternProperties?: Readonly<Record<string, Node>>;
  readonly additionalProperties?: Node | boolean;
  readonly items?: Node | boolean;
  readonly prefixItems?: ReadonlyArray<Node>;
  readonly anyOf?: ReadonlyArray<Node>;
  readonly allOf?: ReadonlyArray<Node>;
}

const NodeRef = Schema.suspend((): Schema.Codec<Node> => Node);
const NodeList = Schema.optionalKey(Schema.Array(NodeRef));
const NodeMap = Schema.optionalKey(Schema.Record(Schema.String, NodeRef));
const NodeOrFlag = Schema.optionalKey(Schema.Union([Schema.Boolean, NodeRef]));
const Limit = Schema.optionalKey(Schema.Finite);

const Node: Schema.Codec<Node> = Schema.Struct({
  $ref: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(Schema.Array(Schema.Json)),
  maxLength: Limit,
  maxItems: Limit,
  maxProperties: Limit,
  properties: NodeMap,
  patternProperties: NodeMap,
  additionalProperties: NodeOrFlag,
  items: NodeOrFlag,
  prefixItems: NodeList,
  anyOf: NodeList,
  allOf: NodeList,
});

const decodeNode = Schema.decodeUnknownSync(Node);

// A reference, a union and a fixed list of values have no size of their own.
const isSized = ({ $ref, anyOf, enum: values }: Node): boolean =>
  $ref === undefined && anyOf === undefined && values === undefined;

const limitProblem = (node: Node): string | null => {
  switch (node.type) {
    case undefined:
      return "accepts any value. Name the type";
    case "string":
      return node.maxLength === undefined ? "needs a maximum length" : null;
    case "array":
      return node.maxItems === undefined ? "needs a maximum number of items" : null;
    case "object":
      return node.maxProperties === undefined && node.additionalProperties !== false
        ? "needs a maximum number of properties"
        : null;
    default:
      return null;
  }
};

type Place = readonly [path: string, node: Node];

const nested = (path: string, node: Node | boolean | undefined): ReadonlyArray<Place> =>
  node === undefined || node === true || node === false ? [] : [[path, node]];

const childrenOf = ([path, node]: Place): ReadonlyArray<Place> => [
  ...Object.entries({ ...node.properties, ...node.patternProperties }).map(
    ([key, child]): Place => [path === "" ? key : `${path}.${key}`, child],
  ),
  ...nested(`${path}.values`, node.additionalProperties),
  ...nested(`${path}.items`, node.items),
  ...[...(node.prefixItems ?? []), ...(node.anyOf ?? []), ...(node.allOf ?? [])].map(
    (child): Place => [path, child],
  ),
];

const problemsAt = (place: Place): ReadonlyArray<string> => {
  const [path, node] = place;
  const limit = isSized(node) ? limitProblem(node) : null;

  const secrets = Object.keys(node.properties ?? {}).filter((key) =>
    SECRET.test(key.toLowerCase().replaceAll(/[^a-z]/gu, "")),
  );

  return [
    ...(limit === null ? [] : [`input ${path} ${limit}.`]),
    ...secrets.map(
      (key) => `input ${path === "" ? key : `${path}.${key}`} looks like a secret. Remove it.`,
    ),
    ...childrenOf(place).flatMap(problemsAt),
  ];
};

const inputProblems = (schema: Schema.Constraint): ReadonlyArray<string> => {
  const document = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" });

  const definitions = Object.entries(document.definitions).map(([name, node]): Place => [
    name,
    decodeNode(node),
  ]);

  const written = decodeNode(document.schema);
  const root = definitions.find(([name]) => written.$ref === `#/$defs/${name}`)?.[1] ?? written;

  if (root.type !== "object" || root.additionalProperties !== false) {
    return ["input must be a struct with named fields. For an action without input, use noInput."];
  }

  return [["", written] as const, ...definitions].flatMap(problemsAt);
};

const attempt = <A>(convert: () => A): Result.Result<A, string> =>
  Result.try({
    try: convert,
    catch: (error) => (error instanceof Error ? error.message : String(error)),
  });

const problemsOf = (action: Action): ReadonlyArray<string> => {
  const input = attempt(() => inputProblems(action.input));
  const output = attempt(() => Schema.toJsonSchemaDocument(action.output));

  return [
    ...(NAME.test(action.name) ? [] : ["name must be verb_noun, such as rename_tenant."]),
    ...(ONE_SENTENCE.test(action.does) && action.does.length <= MAX_SENTENCE
      ? []
      : [`does must be one sentence of at most ${MAX_SENTENCE} characters, with a full stop.`]),
    ...(Result.isSuccess(input) ? input.success : [`input has no JSON Schema. ${input.failure}`]),
    ...(Result.isSuccess(output) ? [] : [`output has no JSON Schema. ${output.failure}`]),
  ];
};

export const checkRules = (actions: ReadonlyArray<Action>): void => {
  const problems = actions.flatMap((action) =>
    problemsOf(action).map((problem) => `${action.name}: ${problem}`),
  );

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
};
