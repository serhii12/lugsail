import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  action,
  implement,
  noInput,
} from "../../src/server/business/action/action.ts";

const Text = Schema.String.check(Schema.isMaxLength(80));

// Two actions may not share a name, so each test makes one of its own.
let made = 0;

const newAction = (changes: Partial<Action> = {}): Action => {
  made += 1;

  return action({ ...good, name: `invite_member_${made}`, ...changes });
};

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

const withInput = (input: Action["input"]) => newAction({ input });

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
    ["an optional field", Schema.optionalKey(Text)],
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
        Schema.withDecodingDefaultKey(Effect.succeed({ open: true })),
      ),
      status: Schema.Literals(["draft", "sent"]),
      label: Label,
    });

    expect(start(withInput(input))).not.toThrow();
  });

  it("with a sentence of 200 characters", () => {
    expect(start(newAction({ does: `${"a".repeat(199)}.` }))).not.toThrow();
  });
});

const NAMED = "must name each of its fields";
const LIST = "must be Schema.Array with Schema.isMaxLength";
const LENGTH = "needs Schema.isMaxLength";
const HIDDEN = "may turn text only into";
const TYPE = "has a type that no input may have";
const UNDEFINED = "may be undefined, which JSON cannot say";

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
    [
      "a field whose published form would be null",
      Schema.optional(Text),
      `input.field ${UNDEFINED}`,
    ],
    [
      "a default for a value that is undefined",
      Schema.Int.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
      `input.field ${UNDEFINED}`,
    ],
    [
      "an undefined value deep inside",
      shortList(Schema.Struct({ note: Schema.optional(Text) })),
      `input.field[].note ${UNDEFINED}`,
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
    ["one word as a name", { name: "invite" }, "name must be verb_noun"],
    ["a name in camel case", { name: "inviteMember" }, "name must be verb_noun"],
    ["a name of 65 bytes", { name: `make_${"a".repeat(60)}` }, "name must be at most 64 bytes"],
    ["a sentence with no full stop", { does: "Invite a person" }, "one sentence"],
    ["two sentences", { does: "Invite a person. They get mail." }, "one sentence"],
    ["201 characters", { does: `${"a".repeat(200)}.` }, "at most 200 characters"],
  ])("%s", (_case, declared, message) => {
    expect(start(newAction(declared))).toThrow(message);
  });

  it("a name that another action has", () => {
    const { name } = newAction();

    expect(() => newAction({ name })).toThrow(`Two actions are named ${name}`);
  });

  it("a plain object that skipped action()", () => {
    expect(start(good)).toThrow("invite_member: declare it with action()");
  });

  it.each(["input", "output"] as const)("an %s with no JSON Schema", (side) => {
    const schema = Schema.Struct({ [Symbol.for("hidden")]: Text });

    expect(start(newAction({ [side]: schema }))).toThrow(`${side} has no JSON Schema`);
  });

  it("and the message lists every problem, with the action's name", () => {
    const input = Schema.Struct({ a: Schema.String, b: Schema.Unknown });

    expect(start(newAction({ name: "ask", does: "Ask", input }))).toThrow(
      /^ask: name must .*\nask: does must .*\nask: input\.a .*\nask: input\.b .*$/u,
    );
  });
});

describe("a list in an answer", () => {
  const Row = Schema.Struct({ id: Text });
  const Rows = Schema.Array(Row);

  it.each([
    ["a list", Rows, "output"],
    [
      "a list in a field that may be null",
      Schema.Struct({ rows: Schema.NullOr(Rows) }),
      "output.rows",
    ],
    ["a list in a list", Schema.Struct({ rows: shortList(Rows) }), "output.rows[]"],
    ["one or more", Schema.NonEmptyArray(Row), "output"],
    [
      "a list behind a name",
      Schema.Struct({ all: Rows.annotate({ identifier: "Rows" }) }),
      "output Rows",
    ],
    [
      "a list that is made from another value",
      Schema.Struct({ rows: Schema.OptionFromNullOr(Schema.Array(Schema.DateFromString)) }),
      "output.rows",
    ],
  ])("needs a maximum: %s", (_case, output, path) => {
    expect(start(newAction({ output }))).toThrow(`${path} needs Schema.isMaxLength on the list`);
  });

  it("may have a maximum, or a fixed number of values", () => {
    const Dates = Schema.Array(Schema.DateFromString).check(Schema.isMaxLength(3));
    const output = Schema.Struct({ dates: Dates, pair: Schema.Tuple([Text, Text]) });

    expect(start(newAction({ output }))).not.toThrow();
  });
});
