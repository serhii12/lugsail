import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { execute } from "../../src/server/business/action/action.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { publicCall } from "../support/calls.ts";
import { PosterStore, type Wanted, Printer, orderPoster } from "../support/posters.ts";
import { type FindKey, forgetsKeys, onceContract, runWith } from "./once.ts";

interface Print extends Wanted {
  readonly id: string;
}

// Prints once for each key that it still knows, and finds a print right after it was
// started. It does what it is asked also when the answer gets lost on the way back.
const printService = () => {
  const prints: Print[] = [];
  const keys = new Map<string, Print>();
  const lost = new Set<"print" | "find">();

  const answer = <A>(call: "print" | "find", value: A) =>
    lost.has(call) ? Effect.die("The connection broke") : Effect.succeed(value);

  const service = Layer.succeed(Printer)({
    print: (key, wanted) =>
      Effect.suspend(() => {
        const print = keys.get(key) ?? { id: crypto.randomUUID(), ...wanted };

        if (!keys.has(key)) {
          keys.set(key, print);
          prints.push(print);
        }

        return answer("print", print.id);
      }),
    find: (posterId) =>
      Effect.suspend(() =>
        answer("find", prints.find((print) => print.posterId === posterId)?.id ?? null),
      ),
  });

  return { prints, keys, lost, service };
};

const INPUT = { item: "Whale", quantity: 1 };

export const postersContract = (
  services: () => Layer.Layer<PosterStore | IdempotencyStore>,
  findKey: FindKey | null,
) => {
  const shared = printService();

  onceContract(
    {
      ready: orderPoster,
      call: () => Effect.succeed(publicCall()),
      input: INPUT,
      other: { item: "Boat", quantity: 2 },
      effects: () => PosterStore.use((store) => store.count),
      outside: () => shared.prints.length,
      refused: {},
    },
    () => Layer.merge(services(), shared.service),
    findKey,
  );

  describe("a poster that is printed at another service", () => {
    const run = runWith(services);

    const count = () => run(PosterStore.use((store) => store.count));

    // Each call runs, because the gate forgot the key.
    const start = () => {
      const { service, ...printer } = printService();
      const call = { ...publicCall(), idempotencyKey: crypto.randomUUID() };
      const gate = Layer.merge(forgetsKeys, service);

      return {
        ...printer,
        poster: () => run(Effect.provide(execute(orderPoster, call, INPUT), gate)),
      };
    };

    it("is printed once as it was asked for, and then needs the printer no more", async () => {
      const { prints, lost, poster } = start();
      const answer = await poster();

      lost.add("print").add("find");

      expect(await poster()).toEqual(answer);
      expect(prints).toEqual([{ id: answer.print, posterId: answer.id, ...INPUT }]);
    });

    it("is not printed again when the answer was lost and the printer forgot its key", async () => {
      const { prints, keys, lost, poster } = start();
      const before = await count();

      lost.add("print");
      await expect(poster()).rejects.toThrow("The connection broke");

      keys.clear();
      lost.clear();
      lost.add("find");
      await expect(poster()).rejects.toThrow("The connection broke");

      lost.clear();

      const answer = await poster();

      expect(prints).toEqual([{ id: answer.print, posterId: answer.id, ...INPUT }]);
      expect((await count()) - before).toBe(1);
    });
  });
};
