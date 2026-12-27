import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  action,
  implement,
  noInput,
} from "../../src/server/business/action/action.ts";

const Text = Schema.String.check(Schema.isMaxLength(80));

let made = 0;

const start = (sides: Partial<Pick<Action, "input" | "output">>) => () => {
  made += 1;

  const tag = action<Action>({
    name: `tag_person_${made}`,
    does: "Tag a person.",
    allowed: "signed-in",
    input: noInput,
    output: Schema.Null,
    refuses: [],
    ...sides,
  });

  return implement({ tag }, { tag: () => Effect.die("never runs") });
};

const INPUT = Schema.Struct({
  email: Text,
  role: Schema.Literals(["admin", "member"]),
  tags: Schema.optionalKey(Schema.Array(Text).check(Schema.isMaxLength(5))),
  note: Schema.NullOr(Text),
});

const OUTPUT = Schema.Struct({ id: Schema.String });

describe("JSON Schema for OpenAPI and MCP", () => {
  it.each([
    ["an example", { examples: ["a private link"] }, ".examples"],
    ["a default", { default: "a private link" }, ".default"],
    ["a rule that the contract has no word for", { contentEncoding: "base64" }, ".contentEncoding"],
  ])("is never made with %s", (_case, annotations, keyword) => {
    const sample = Schema.Struct({ field: Text.annotate(annotations) });

    for (const side of ["input", "output"] as const) {
      expect(start({ [side]: sample })).toThrow(
        `${side} gives a JSON Schema with properties.field`,
      );
      expect(start({ [side]: sample })).toThrow(keyword);
    }
  });

  it("takes only names that OpenAPI takes too", () => {
    const Named = Schema.Struct({ id: Text }).annotate({ identifier: "My row/1" });

    expect(start({ input: Schema.Struct({ row: Named }) })).toThrow(
      "input gives a JSON Schema with $defs.My row/1",
    );
  });

  it("describes the input and the output of an action", () => {
    const strict = { onExcessProperty: "error" } as const;

    expect({
      input: Schema.toJsonSchemaDocument(INPUT, strict).schema,
      output: Schema.toJsonSchemaDocument(OUTPUT, strict).schema,
    }).toEqual({
      input: {
        type: "object",
        properties: {
          email: { type: "string", maxLength: 80 },
          role: { type: "string", enum: ["admin", "member"] },
          tags: { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 5 },
          note: { anyOf: [{ type: "string", maxLength: 80 }, { type: "null" }] },
        },
        required: ["email", "role", "note"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    });
  });
});
