import { Result, Schema } from "effect";

import { fieldIssues } from "../../../foundation/field-issues.ts";

const Name = Schema.String.check(Schema.isPattern(/^[\w.-]+$/u));

const Count = Schema.optionalKey(Schema.Int);

const Limit = Schema.optionalKey(Schema.Finite);

const One = Schema.suspend((): Schema.Codec<WireSchema> => WireSchema);

const Many = Schema.optionalKey(Schema.Array(One));

// JSON Schema 2020-12, with every keyword that may be published. An example or a default could hold a
// real ID or link, so neither is here.
export interface WireSchema {
  readonly type?: "string" | "number" | "integer" | "boolean" | "array" | "object" | "null";
  readonly title?: string;
  readonly description?: string;
  readonly enum?: ReadonlyArray<Schema.Json>;
  readonly const?: Schema.Json;
  readonly properties?: Readonly<Record<string, WireSchema>>;
  readonly required?: ReadonlyArray<string>;
  readonly additionalProperties?: boolean | WireSchema;
  readonly items?: WireSchema;
  readonly prefixItems?: ReadonlyArray<WireSchema>;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly format?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly multipleOf?: number;
  readonly anyOf?: ReadonlyArray<WireSchema>;
  readonly oneOf?: ReadonlyArray<WireSchema>;
  readonly allOf?: ReadonlyArray<WireSchema>;
  // Always #/$defs/<name>, in the $defs at the root of the same schema.
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, WireSchema>>;
}

const WireSchema: Schema.Codec<WireSchema> = Schema.Struct({
  type: Schema.optionalKey(
    Schema.Literals(["string", "number", "integer", "boolean", "array", "object", "null"]),
  ),
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(Schema.Array(Schema.Json)),
  const: Schema.optionalKey(Schema.Json),
  properties: Schema.optionalKey(Schema.Record(Schema.String, One)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  additionalProperties: Schema.optionalKey(Schema.Union([Schema.Boolean, One])),
  items: Schema.optionalKey(One),
  prefixItems: Many,
  minItems: Count,
  maxItems: Count,
  minLength: Count,
  maxLength: Count,
  pattern: Schema.optionalKey(Schema.String),
  format: Schema.optionalKey(Schema.String),
  minimum: Limit,
  maximum: Limit,
  exclusiveMinimum: Limit,
  exclusiveMaximum: Limit,
  multipleOf: Limit,
  anyOf: Many,
  oneOf: Many,
  allOf: Many,
  $ref: Schema.optionalKey(Schema.String),
  $defs: Schema.optionalKey(Schema.Record(Name, One)),
});

// The gate refuses unknown fields with this too, so what is published is what it accepts.
export const STRICT = { onExcessProperty: "error", errors: "all" } as const;

const documentOf = (schema: Schema.Constraint) => {
  const { schema: root, definitions } = Schema.toJsonSchemaDocument(schema, STRICT);

  return Object.keys(definitions).length === 0 ? root : { ...root, $defs: definitions };
};

const LOCAL = "#/$defs/";

// A schema with a name, such as a Schema.Class, is only a $ref at its root. This puts what it names
// there. The name stays when the schema uses it inside too.
const unnamed = (schema: WireSchema): WireSchema => {
  const { $ref = "", $defs = {}, ...rest } = schema;
  const name = $ref.startsWith(LOCAL) ? $ref.slice(LOCAL.length) : "";
  const { [name]: root, ...others } = $defs;

  if (root === undefined || Object.keys(rest).length > 0) {
    return schema;
  }

  const isUsed = JSON.stringify([root, others]).includes(JSON.stringify($ref));
  const kept = isUsed ? $defs : others;

  return Object.keys(kept).length === 0 ? root : { ...root, $defs: kept };
};

export const wireSchemaOf = (schema: Schema.Constraint): WireSchema =>
  unnamed(Schema.decodeUnknownSync(WireSchema, STRICT)(documentOf(schema)));

const isUnbounded = (list: WireSchema): boolean =>
  list.type === "array" &&
  [list, ...(list.allOf ?? [])].every(({ maxItems }) => maxItems === undefined);

const unboundedIn = (path: string, schema: WireSchema): ReadonlyArray<string> => {
  const { items, prefixItems = [], anyOf = [], oneOf = [], allOf = [] } = schema;
  const { properties = {}, $defs = {} } = schema;

  return [
    ...(isUnbounded(schema) ? [path] : []),
    ...[...prefixItems, ...(items === undefined ? [] : [items])].flatMap((item) =>
      unboundedIn(`${path}[]`, item),
    ),
    ...[...anyOf, ...oneOf, ...allOf].flatMap((part) => unboundedIn(path, part)),
    ...Object.entries(properties).flatMap(([name, field]) => unboundedIn(`${path}.${name}`, field)),
    ...Object.entries($defs).flatMap(([name, held]) => unboundedIn(`${path} ${name}`, held)),
  ];
};

const decodeWire = Schema.decodeUnknownResult(WireSchema, STRICT);

const unpublished = (side: string, schema: Schema.Constraint): ReadonlyArray<string> =>
  Result.match(decodeWire(documentOf(schema)), {
    onSuccess: () => [],
    onFailure: ({ issue }) =>
      fieldIssues(issue).map(
        ({ field }) =>
          `${side} gives a JSON Schema with ${field}, which the published contract does not take. Its keywords and names are in wire-schema.ts.`,
      ),
  });

const problemsIn = (side: "input" | "output", schema: Schema.Constraint): ReadonlyArray<string> => {
  const problems = unpublished(side, schema);

  return side === "input" || problems.length > 0
    ? problems
    : unboundedIn(side, wireSchemaOf(schema)).map(
        (path) => `${path} needs Schema.isMaxLength on the list, or an answer could grow forever.`,
      );
};

// Why a side of an action cannot be published as it is.
export const wireProblems = (
  side: "input" | "output",
  schema: Schema.Constraint,
): ReadonlyArray<string> =>
  Result.match(
    Result.try(() => problemsIn(side, schema)),
    {
      onSuccess: (problems) => problems,
      onFailure: (error) => [`${side} has no JSON Schema. ${String(error)}`],
    },
  );
