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

interface DeepNode {
  readonly child?: DeepNode | null;
}

const DeepNode: Schema.Codec<DeepNode> = Schema.Struct({
  child: Schema.optionalKey(Schema.NullOr(Schema.suspend(() => DeepNode))),
});

interface Answer {
  readonly id: string | Answer;
}

// Reaches the same schema again, but now as an ID.
const Hidden: Schema.Codec<string | Answer> = Schema.Union([
  Text,
  Schema.Struct({ id: Schema.suspend(() => Hidden) }),
]);

let made = 0;

const newAction = (changes: Partial<Action>): Action => {
  made += 1;

  return action({
    name: `show_board_${made}`,
    does: "Show the board.",
    allowed: ["owner"],
    input: noInput,
    output: Schema.Null,
    refuses: [],
    ...changes,
  });
};

const start = (declared: Action) => () =>
  implement({ it: declared }, { it: () => Effect.die("never runs") });

const withOutput = (output: Action["output"]) => start(newAction({ output }));

describe("an output that stops the start-up", () => {
  const OPEN = "must name each of its fields";

  it.each([
    ["an empty struct, which lets every field through", Schema.Struct({}), "output"],
    ["nothing at all", Schema.Void, "output"],
    ["unknown JSON", Schema.Unknown, "output"],
    ["an unknown field", Schema.Struct({ row: Schema.Unknown }), "output.row"],
    ["any field", Schema.Struct({ row: Schema.NullOr(Schema.Any) }), "output.row"],
    ["a list of empty structs", Schema.Array(Schema.Struct({})), "output[]"],
    ["a record, which lets every column through", Schema.Record(Schema.String, Text), "output"],
    [
      "a struct with room for more",
      Schema.StructWithRest(Schema.Struct({ name: Text }), [Schema.Record(Schema.String, Text)]),
      "output",
    ],
    ["raw JSON", Schema.Struct({ row: Schema.Json }), "output.row"],
    ["anything behind a recursion", Schema.suspend(() => Schema.Struct({})), "output"],
  ])("%s", (_case, output, path) => {
    expect(withOutput(output)).toThrow(`${path} ${OPEN}`);
  });

  it.each([
    ["a date that is not text yet", Schema.Struct({ at: Schema.Date })],
    ["a whole number without a limit", Schema.Struct({ at: Schema.NullOr(Schema.BigInt) })],
    ["a number that may be NaN", Schema.Struct({ at: Schema.Number })],
    ["a field that must be there but has no value", Schema.Struct({ at: Schema.Undefined })],
    ["a list with holes", Schema.Struct({ at: Schema.Array(Schema.UndefinedOr(Text)) })],
  ])("%s, because JSON cannot carry it", (_case, output) => {
    expect(withOutput(output)).toThrow("output.at");
  });

  it.each([
    ["null", Schema.Null],
    ["a date as text", Schema.Struct({ at: Schema.OptionFromNullOr(Schema.DateFromString) })],
    ["a list", Schema.Array(Schema.Struct({ id: Text })).check(Schema.isMaxLength(9))],
    ["an optional field", Schema.Struct({ note: Schema.optional(Text) })],
    ["recursion", DeepNode],
  ])("but not %s", (_case, output) => {
    expect(withOutput(output)).not.toThrow();
  });
});

const forAnyone = (changes: Partial<Action>) => start(newAction({ allowed: "anyone", ...changes }));

describe("an action for anyone", () => {
  it.each([
    ["id", Schema.Struct({ id: Schema.String })],
    ["resultId", Schema.Struct({ resultId: Schema.NullOr(Text) })],
    ["id", Schema.Struct({ results: Schema.Array(Schema.Struct({ id: Text })) })],
    ["id", Schema.Struct({ id: Schema.Int })],
    ["id", Schema.Struct({ id: Schema.Literals(["1", "2"]) })],
    ["id", Hidden],
    // Both orders: the walk must not skip a schema that it saw at another path.
    ["id", Schema.Struct({ id: Text, text: Text })],
    ["id", Schema.Struct({ text: Text, id: Text })],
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

  it("may not have a name that the check against bots cannot carry", () => {
    expect(forAnyone({ costs: true, name: `make_${"a".repeat(28)}` })).toThrow("at most 32");
  });

  it("may not ask for a person's yes, because nobody is signed in", () => {
    expect(forAnyone({ confirm: true })).toThrow("confirm needs someone signed in");
  });
});
