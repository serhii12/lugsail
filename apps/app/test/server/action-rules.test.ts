import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  action,
  implement,
  noInput,
} from "../../src/server/business/action/action.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";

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

const asJson = <S extends Schema.Constraint>(schema: S) =>
  Text.pipe(Schema.decodeTo(Schema.fromJsonString(schema)));

const withDefault = <S extends Schema.Codec<unknown, string>>(schema: S) =>
  schema.pipe(Schema.withDecodingDefault(Effect.succeed("{}")));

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

  it("with the inputs that products need", () => {
    const input = Schema.Struct({
      id: Schema.String.check(Schema.isUUID()),
      email: Schema.String.check(Schema.isBetweenLength(3, 254), Schema.isPattern(/@/u)),
      price: Text.pipe(Schema.decodeTo(Schema.BigDecimalFromString)),
      quantity: Text.pipe(Schema.decodeTo(Schema.FiniteFromString)),
      dueOn: Text.pipe(Schema.decodeTo(Schema.DateFromString)),
      startsAt: Schema.optionalKey(Text.pipe(Schema.decodeTo(Schema.DateTimeUtcFromString))),
      tags: Schema.Array(Text).check(Schema.isBetweenLength(0, 10)),
      reviewers: Schema.NonEmptyArray(Text).check(Schema.isMaxLength(5)),
      note: Schema.OptionFromOptionalKey(Text),
      summary: Schema.OptionFromNullOr(Text),
      pageSize: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
      filter: Schema.Struct({ open: Schema.Boolean }).pipe(
        Schema.withDecodingDefault(Effect.succeed({ open: true })),
      ),
      status: Schema.Literals(["draft", "sent"]),
      label: Label,
    });

    expect(start(withInput(input))).not.toThrow();
  });

  it("with a sentence of 200 characters", () => {
    expect(start(action({ ...good, does: `${"a".repeat(199)}.` }))).not.toThrow();
  });
});

const NAMED = "must name each of its fields";
const LIST = "must be Schema.Array with Schema.isMaxLength";
const LENGTH = "needs Schema.isMaxLength";
const HIDDEN = "may turn text only into";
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
    ["a number that may be NaN", Schema.Number, "Use Schema.Finite or Int"],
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
    ["JSON in a string with a default", withDefault(asJson(Settings)), HIDDEN],
    ["unknown JSON in a string with a default", withDefault(asJson(Schema.Unknown)), HIDDEN],
    ["recursive JSON in a string with a default", withDefault(asJson(DeepNode)), HIDDEN],
    ["JSON in a nullable string", Schema.NullOr(asJson(Settings)), HIDDEN],
    ["JSON in an optional string", Schema.OptionFromNullOr(asJson(Settings)), HIDDEN],
    [
      "JSON in a field of a second struct",
      Schema.Struct({ raw: Text }).pipe(Schema.decodeTo(Schema.Struct({ raw: asJson(Settings) }))),
      HIDDEN,
    ],
    ["text that may become NaN", Text.pipe(Schema.decodeTo(Schema.NumberFromString)), HIDDEN],
    ["money without a limit", Schema.BigDecimalFromString, LENGTH],
    ["a list of one or more without a limit", Schema.NonEmptyArray(Text), LIST],
    ["a date that JSON cannot carry", Schema.Date, TYPE],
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

  it.each(["input", "output"] as const)("an %s with no JSON Schema", (side) => {
    const schema = Schema.Struct({ [Symbol.for("hidden")]: Text });

    expect(start(action({ ...good, [side]: schema }))).toThrow(`${side} has no JSON Schema`);
  });

  it("and the message lists every problem, with the action's name", () => {
    const input = Schema.Struct({ a: Schema.String, b: Schema.Unknown });

    expect(start(action({ ...good, name: "invite", does: "Invite", input }))).toThrow(
      /^invite: name must .*\ninvite: does must .*\ninvite: input\.a .*\ninvite: input\.b .*$/u,
    );
  });
});

const withOutput = (output: Action["output"]) => start(action({ ...good, output }));

describe("an output that stops the start-up", () => {
  const OPEN = "must name each of its fields";

  it.each([
    ["an empty struct, which lets every field through", Schema.Struct({}), "output"],
    ["nothing at all", Schema.Void, "output"],
    ["unknown JSON", Schema.Unknown, "output"],
    ["an unknown field", Schema.Struct({ row: Schema.Unknown }), "output.row"],
    ["any field", Schema.Struct({ row: Schema.NullOr(Schema.Any) }), "output.row"],
    ["a list of empty structs", Schema.Array(Schema.Struct({})), "output[]"],
    ["a record of anything", Schema.Record(Schema.String, Schema.Unknown), "output.*"],
    ["anything behind a recursion", Schema.suspend(() => Schema.Struct({})), "output"],
  ])("%s", (_case, output, path) => {
    expect(withOutput(output)).toThrow(`${path} ${OPEN}`);
  });

  it.each([
    ["null", Schema.Null],
    ["a list", Schema.Array(Schema.Struct({ id: Text }))],
    ["an optional field", Schema.Struct({ note: Schema.optional(Text) })],
    ["recursion", DeepNode],
  ])("but not %s", (_case, output) => {
    expect(withOutput(output)).not.toThrow();
  });
});

const forAnyone = (changes: Partial<Action>) =>
  start(action({ ...good, allowed: "anyone", output: Schema.Null, ...changes }));

describe("an action for anyone", () => {
  it.each([
    ["id", Schema.Struct({ id: Schema.String })],
    ["resultId", Schema.Struct({ resultId: Schema.NullOr(Text) })],
    ["id", Schema.Struct({ results: Schema.Array(Schema.Struct({ id: Text })) })],
    ["id", Schema.Struct({ id: Schema.Int })],
  ])("may not answer with a guessable %s", (name, output) => {
    expect(forAnyone({ output })).toThrow(`${name} must be a PublicId`);
  });

  it("may not take a guessable ID", () => {
    expect(forAnyone({ input: Schema.Struct({ id: Text }) })).toThrow(
      "input.id must be a PublicId",
    );
  });

  it("may use IDs that nobody can guess", () => {
    const ids = Schema.Struct({ id: PublicId, parentId: Schema.NullOr(PublicId) });

    expect(forAnyone({ input: ids, output: ids })).not.toThrow();
  });

  it("may not ask for a person's yes, because nobody is signed in", () => {
    expect(forAnyone({ confirm: true })).toThrow("confirm needs someone signed in");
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
