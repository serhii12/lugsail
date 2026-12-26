import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  action,
  implement,
  noInput,
} from "../../src/server/business/action/action.ts";

const Text = Schema.String.check(Schema.isMaxLength(80));

const good = action({
  name: "invite_member",
  does: "Invite a person to the workspace.",
  allowed: ["owner"],
  input: Schema.Struct({
    email: Text,
    role: Schema.Literals(["admin", "member"]),
    tags: Schema.optionalKey(Schema.Array(Text).check(Schema.isMaxLength(5))),
    note: Schema.NullOr(Text),
    limits: Schema.Record(Text, Schema.Int).check(Schema.isMaxProperties(3)),
  }),
  output: Schema.Struct({ id: Schema.String }),
  refuses: ["already-member"],
});

const start = (declared: Action) => () =>
  implement({ it: declared }, { it: () => Effect.die("never runs") });

const withField = (field: Schema.ConstraintDecoder<unknown>): Action => ({
  ...good,
  input: Schema.Struct({ field }),
});

const withSecret = (name: string): Action => ({
  ...good,
  input: Schema.Struct({ nested: Schema.Struct({ [name]: Text }) }),
});

describe("the rules that an action must pass at start-up", () => {
  it.each([
    ["a full input", good],
    ["no input", { ...good, input: noInput }],
    ["a sentence of 200 characters", { ...good, does: `${"a".repeat(199)}.` }],
    ["an input with its own identifier", withField(Text.annotate({ identifier: "Label" }))],
  ])("accepts %s", (_case, declared) => {
    expect(start(declared)).not.toThrow();
  });

  it.each([
    ["one word", { ...good, name: "invite" }, "name must be verb_noun"],
    ["camel case", { ...good, name: "inviteMember" }, "name must be verb_noun"],
    ["no full stop", { ...good, does: "Invite a person" }, "one sentence"],
    ["two sentences", { ...good, does: "Invite a person. They get mail." }, "one sentence"],
    ["201 characters", { ...good, does: `${"a".repeat(200)}.` }, "at most 200 characters"],
  ])("refuses a name or sentence with %s", (_case, declared, message) => {
    expect(start(declared)).toThrow(message);
  });

  it.each([
    ["a string", Schema.String, "field needs a maximum length"],
    ["an optional string", Schema.NullOr(Schema.String), "field needs a maximum length"],
    ["a string in a list", Schema.Array(Schema.String).check(Schema.isMaxLength(2)), "field.items"],
    ["a named string", Schema.String.annotate({ identifier: "Label" }), "needs a maximum length"],
    ["a list", Schema.Array(Text), "field needs a maximum number of items"],
    ["a record", Schema.Record(Text, Schema.Int), "field needs a maximum number of properties"],
    ["an unknown value", Schema.Unknown, "field accepts any value"],
    ["an empty struct", Schema.Struct({}), "field accepts any value"],
  ])("refuses an input where %s has no limit", (_case, field, message) => {
    expect(start(withField(field))).toThrow(message);
  });

  it.each(["password", "clientSecret", "api_key", "apiKey", "accessToken", "privateKey"])(
    "refuses an input field named %s",
    (name) => {
      expect(start(withSecret(name))).toThrow(`nested.${name} looks like a secret`);
    },
  );

  it("points to noInput when the whole input is an empty struct", () => {
    expect(start({ ...good, input: Schema.Struct({}) })).toThrow("use noInput");
  });

  it("names the action and lists every problem at once", () => {
    expect(start({ ...withField(Schema.String), name: "invite", does: "Invite" })).toThrow(
      /^invite: name must .*\ninvite: does must .*\ninvite: input field needs .*$/u,
    );
  });
});

describe("JSON Schema for OpenAPI and MCP", () => {
  it("describes the input and the output of an action", () => {
    const strict = { onExcessProperty: "error" } as const;

    expect({
      input: Schema.toJsonSchemaDocument(good.input, strict).schema,
      output: Schema.toJsonSchemaDocument(good.output, strict).schema,
    }).toEqual({
      input: {
        type: "object",
        properties: {
          email: { type: "string", maxLength: 80 },
          role: { type: "string", enum: ["admin", "member"] },
          tags: { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 5 },
          note: { anyOf: [{ type: "string", maxLength: 80 }, { type: "null" }] },
          limits: {
            type: "object",
            propertyNames: { type: "string", maxLength: 80 },
            additionalProperties: {
              type: "integer",
              minimum: Number.MIN_SAFE_INTEGER,
              maximum: Number.MAX_SAFE_INTEGER,
            },
            maxProperties: 3,
          },
        },
        required: ["email", "role", "note", "limits"],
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

  it("stops the start-up when a schema has no JSON form", () => {
    const output = Schema.Struct({ [Symbol.for("hidden")]: Schema.String });

    expect(start({ ...good, output })).toThrow("invite_member: output has no JSON Schema");
  });
});
