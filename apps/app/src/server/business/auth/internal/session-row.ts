import { Effect, Option, Schema } from "effect";

import { SessionRecord, UserId } from "../auth.ts";

const decodeRow = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...SessionRecord.fields, userId: Schema.String })),
);

const isUserId = Schema.is(UserId);

// The first row, or none. `remove` takes a session away that belongs to none of our users.
export const readSession = <E>(
  rows: ReadonlyArray<object> | undefined,
  remove: Effect.Effect<unknown, E>,
) =>
  Effect.gen(function* () {
    const [row] = yield* decodeRow(rows);

    if (row === undefined) {
      return Option.none<SessionRecord>();
    }

    const { userId } = row;

    if (!isUserId(userId)) {
      yield* remove;

      return Option.none<SessionRecord>();
    }

    return Option.some<SessionRecord>({ ...row, userId });
  });
