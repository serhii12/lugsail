import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  action,
  implement,
  noInput,
} from "../../src/server/business/action/action.ts";

const Text = Schema.String.check(Schema.isMaxLength(80));

const good = {
  name: "invite_member",
  does: "Invite a person to the workspace.",
  allowed: ["owner"],
  input: Schema.Struct({
    email: Text,
    role: Schema.Literals(["admin", "member"]),
    tags: Schema.optionalKey(Schema.Array(Text).check(Schema.isMaxLength(5))),
    note: Schema.NullOr(Text),
  }),
  output: Schema.Struct({ id: Schema.String }),
  refuses: ["already-member"],
} satisfies Action;

const start = (declared: Action) => () =>
  implement({ it: declared }, { it: () => Effect.die("never runs") });

const withInput = (input: Action["input"]) => action({ ...good, input });

const withField = (field: Schema.ConstraintDecoder<unknown>) => withInput(Schema.Struct({ field }));

interface DeepNode {
  readonly child?: DeepNode | null;
}

const DeepNode: Schema.Codec<DeepNode> = Schema.Struct({
  child: Schema.optionalKey(Schema.NullOr(Schema.suspend(() => DeepNode))),
});

const Settings = Schema.Struct({ password: Schema.String });

class Label extends Schema.Class<Label>("Label")({ text: Text }) {}

const shortList = <S extends Schema.Constraint>(item: S) =>
  Schema.Array(item).check(Schema.isMaxLength(5));

const shortMap = Schema.isMaxProperties(3);

describe("an action that may start", () => {
  it.each([
    ["with a full input", good.input],
    ["with no input", noInput],
    ["with a class as its input", Label],
  ])("%s", (_case, input) => {
    expect(start(withInput(input))).not.toThrow();
  });

  it.each([
    ["an optional field", Schema.optional(Text)],
    ["a brand", Text.pipe(Schema.brand("Email"))],
    ["an identifier", Text.annotate({ identifier: "Email" })],
    [
      "a limit in a group of checks",
      Schema.String.check(Schema.isMinLength(1).and(Schema.isMaxLength(9))),
    ],
    ["whole numbers and booleans", Schema.Union([Schema.Int, Schema.Finite, Schema.Boolean])],
    [
      "exactly one of two parts",
      Schema.Union([Schema.Literals(["a"]), Schema.Int], { mode: "oneOf" }),
    ],
    ["a list of structs", shortList(Schema.Struct({ id: Text }))],
    ["a limited string that becomes a date", Text.pipe(Schema.decodeTo(Schema.DateFromString))],
  ])("with %s", (_case, field) => {
    expect(start(withInput(Schema.Struct({ field })))).not.toThrow();
  });

  it("with a sentence of 200 characters", () => {
    expect(start(action({ ...good, does: `${"a".repeat(199)}.` }))).not.toThrow();
  });
});

const NAMED = "must name each of its fields";
const LIST = "must be Schema.Array with Schema.isMaxLength";
const LENGTH = "needs Schema.isMaxLength";
const HIDDEN = "hides data in a string";
const TYPE = "has a type that no input may have";

describe("an input that stops the start-up", () => {
  it.each([
    ["a string without a limit", Schema.String, LENGTH],
    ["a nullable string without a limit", Schema.NullOr(Schema.String), LENGTH],
    [
      "a string that is limited only after a trim",
      Schema.Trim.check(Schema.isMaxLength(9)),
      LENGTH,
    ],
    ["a list without a limit", Schema.Array(Text), LIST],
    ["a list of strings without a limit", shortList(Schema.String), `input.field[] ${LENGTH}`],
    ["a list of unknown values", shortList(Schema.Unknown), `input.field[] ${TYPE}`],
    [
      "a tuple with a rest",
      Schema.TupleWithRest(Schema.Tuple([Text]), [Schema.String, Text]).check(
        Schema.isMaxLength(5),
      ),
      LIST,
    ],
    ["a record", Schema.Record(Schema.String, Schema.Int).check(shortMap), NAMED],
    ["template keys", Schema.Record(Schema.TemplateLiteral(["k_", Schema.String]), Text), NAMED],
    ["an empty struct", Schema.Struct({}), NAMED],
    ["an unknown value", Schema.Unknown, TYPE],
    ["any value", Schema.Any, TYPE],
    ["raw JSON", Schema.Json, TYPE],
    ["a number that may be NaN", Schema.Number, "needs Schema.Finite or Schema.Int"],
    ["recursion", DeepNode, `input.field.child ${TYPE}`],
    [
      "a string that holds JSON",
      Text.pipe(Schema.decodeTo(Schema.fromJsonString(Settings))),
      HIDDEN,
    ],
    [
      "a string that holds a class",
      Text.pipe(Schema.decodeTo(Schema.fromJsonString(Label))),
      HIDDEN,
    ],
    [
      "a string that holds unknown JSON",
      Text.pipe(Schema.decodeTo(Schema.fromJsonString(Schema.Unknown))),
      HIDDEN,
    ],
  ])("%s", (_case, field, message) => {
    expect(start(withField(field))).toThrow(message);
  });

  it.each([
    ["an empty struct", Schema.Struct({})],
    ["a record", Schema.Record(Schema.String, Schema.Int).check(shortMap)],
    ["template keys", Schema.Record(Schema.TemplateLiteral(["k_", Schema.String]), Text)],
  ])("%s as the whole input", (_case, input) => {
    expect(start(withInput(input))).toThrow("use noInput");
  });

  it("a union as the whole input", () => {
    expect(start(withInput(Schema.Union([good.input, Label])))).toThrow("input must be a struct");
  });

  it.each([
    "password",
    "passwd",
    "clientSecret",
    "api_key",
    "apiKey",
    "accessToken",
    "privateKey",
    "jwt",
    "bearerValue",
    "cookie",
    "sessionId",
    "session_id",
    "authorization",
    "otp",
    "userOtp",
    "pin",
    "pin_code",
    "cvv",
    "signingKey",
  ])("a field named %s", (name) => {
    const nested = shortList(Schema.NullOr(Schema.Struct({ [name]: Text })));

    expect(start(withField(nested))).toThrow(`input.field[].${name} looks like a secret`);
  });

  it.each(["key", "idempotencyKey", "shipping", "opinion", "keyboard", "spinner"])(
    "but not a field named %s",
    (name) => {
      expect(start(withInput(Schema.Struct({ [name]: Text })))).not.toThrow();
    },
  );
});

describe("a declaration that stops the start-up", () => {
  it.each([
    ["one word as a name", { ...good, name: "invite" }, "name must be verb_noun"],
    ["a name in camel case", { ...good, name: "inviteMember" }, "name must be verb_noun"],
    ["a sentence with no full stop", { ...good, does: "Invite a person" }, "one sentence"],
    ["two sentences", { ...good, does: "Invite a person. They get mail." }, "one sentence"],
    ["201 characters", { ...good, does: `${"a".repeat(200)}.` }, "at most 200 characters"],
  ])("%s", (_case, declared, message) => {
    expect(start(action(declared))).toThrow(message);
  });

  it("a plain object that skipped action()", () => {
    expect(start(good)).toThrow("invite_member: declare it with action()");
  });

  it("an output with no JSON Schema", () => {
    const output = Schema.Struct({ [Symbol.for("hidden")]: Schema.String });

    expect(start(action({ ...good, output }))).toThrow("output has no JSON Schema");
  });

  it("and the message lists every problem, with the action's name", () => {
    const input = Schema.Struct({ a: Schema.String, b: Schema.Unknown });

    expect(start(action({ ...good, name: "invite", does: "Invite", input }))).toThrow(
      /^invite: name must .*\ninvite: does must .*\ninvite: input\.a .*\ninvite: input\.b .*$/u,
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
