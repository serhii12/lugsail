// A small product that exists only in tests: a poster with no account, printed at another service.
import { Context, Effect, Layer, Schema } from "effect";

import { action, implement, Refused } from "../../src/server/business/action/action.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";

const Item = Schema.Struct({
  item: Schema.String.check(Schema.isMaxLength(20)),
  quantity: Schema.Int,
});

type Item = typeof Item.Type;

export const Poster = Schema.Struct({
  id: PublicId,
  ...Item.fields,
  // Made with the poster and never changed, so two tries at once are one print.
  printKey: Schema.String,
  // Null until the printer answered.
  printId: Schema.NullOr(Schema.String),
});

export type Poster = typeof Poster.Type;

const actions = {
  orderPoster: action({
    name: "order_poster",
    does: "Order a poster and have it printed.",
    allowed: "anyone",
    once: true,
    input: Item,
    output: Schema.Struct({ id: PublicId, ...Item.fields, print: Schema.String }),
    refuses: ["idempotency-key-reused"],
  }),
};

export interface PosterStoreContract {
  // Makes one poster for each key, also when the gate forgot the key.
  readonly place: (
    key: string,
    item: Item,
  ) => Effect.Effect<Poster, Refused<"idempotency-key-reused">>;
  // Notes that a print is about to start. True for the first one only.
  readonly startPrint: (id: PublicId) => Effect.Effect<boolean>;
  readonly savePrint: (id: PublicId, printId: string) => Effect.Effect<void>;
  readonly count: Effect.Effect<number>;
}

export class PosterStore extends Context.Service<PosterStore, PosterStoreContract>()(
  "PosterStore",
) {}

export interface Wanted extends Item {
  readonly posterId: PublicId;
}

export interface PrinterContract {
  // Prints once for each key, for as long as the service keeps the key.
  readonly print: (key: string, wanted: Wanted) => Effect.Effect<string>;
  // The print of this poster, or null. It must see a print that was started just now, which a
  // search often does not.
  readonly find: (posterId: PublicId) => Effect.Effect<string | null>;
}

export class Printer extends Context.Service<Printer, PrinterContract>()("Printer") {}

const printOnce = Effect.fnUntraced(function* ({ id, item, quantity, printKey, printId }: Poster) {
  if (printId !== null) {
    return printId;
  }

  const store = yield* PosterStore;
  const printer = yield* Printer;

  // An earlier try may have been printed, and the printer may have forgotten its key by now.
  const earlier = (yield* store.startPrint(id)) ? null : yield* printer.find(id);
  const made = earlier ?? (yield* printer.print(printKey, { posterId: id, item, quantity }));

  yield* store.savePrint(id, made);

  return made;
});

export const { orderPoster } = implement(actions, {
  orderPoster: ({ idempotencyKey }, input) =>
    Effect.gen(function* () {
      const store = yield* PosterStore;
      const poster = yield* store.place(idempotencyKey, input);

      return { ...poster, print: yield* printOnce(poster) };
    }),
});

export const newPoster = (item: Item): Poster => ({
  id: newPublicId(),
  item: item.item,
  quantity: item.quantity,
  printKey: crypto.randomUUID(),
  printId: null,
});

// The poster of the first run with a key. None when the input was another one.
export const firstPoster = (
  poster: Poster | undefined,
): Effect.Effect<Poster, Refused<"idempotency-key-reused">> =>
  poster === undefined
    ? Effect.fail(new Refused("idempotency-key-reused"))
    : Effect.succeed(poster);

export const memoryPosterStore = (): Layer.Layer<PosterStore> => {
  const posters = new Map<string, Poster>();
  const started = new Set<PublicId>();

  return Layer.succeed(PosterStore)({
    place: (key, item) =>
      Effect.suspend(() => {
        const poster = posters.get(key) ?? newPoster(item);

        posters.set(key, poster);

        return firstPoster(
          poster.item === item.item && poster.quantity === item.quantity ? poster : undefined,
        );
      }),
    startPrint: (id) =>
      Effect.sync(() => {
        const isFirst = !started.has(id);

        started.add(id);

        return isFirst;
      }),
    savePrint: (id, printId) =>
      Effect.sync(() => {
        for (const [key, poster] of posters) {
          if (poster.id === id) {
            posters.set(key, { ...poster, printId });
          }
        }
      }),
    count: Effect.sync(() => posters.size),
  });
};
