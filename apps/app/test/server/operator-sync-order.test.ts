import { Effect, Layer, Option } from "effect";
import { expect, it, vi } from "vite-plus/test";

import { type Io, type OnDatabase, operate } from "../../hosting/operator.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import type { JobRows } from "../../src/server/business/jobs/internal/stores/memory.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { moveTo, newOrder } from "../contracts/order-database.ts";
import { memoryShop } from "../support/memory-shop.ts";

const COMMAND = "sync-order";

const setup = async (typed: (id: string) => ReadonlyArray<string>) => {
  const jobs: JobRows = new Map();
  const services = Layer.merge(memorySessionStore(), memoryShop(new Map(), jobs));
  const order = newOrder();

  const inStore = <A, E>(use: Effect.Effect<A, E, OrderStore>) =>
    Effect.runPromise(Effect.provide(use, services));

  await inStore(
    OrderStore.use((store) =>
      Effect.gen(function* () {
        const read = yield* store.open(order, 1);

        yield* store.attach(order.id, `cs_${order.id}`);
        yield* store.move(read, moveTo("paid"), 1);
      }),
    ),
  );

  const lines = [...typed(order.id)];
  const ask = vi.fn<Io["ask"]>(async () => lines.shift());

  const reached: OnDatabase = {
    ok: true,
    run: (program) => Effect.runPromise(Effect.provide(program, services)),
  };

  return {
    id: order.id,
    ask,
    syncs: () => [...jobs.values()].filter(({ name }) => name === "sync_stripe"),
    saved: async () =>
      Option.getOrThrow(await inStore(OrderStore.use((store) => store.find(order.id)))),
    run: (args: ReadonlyArray<string> = [COMMAND], onDatabase: OnDatabase = reached) =>
      operate({ args, ask }, onDatabase),
  };
};

it("shows the order, asks, and only adds the job after a typed yes", async () => {
  const { ask, id, run, saved, syncs } = await setup((whole) => [` ${whole} `, " yes "]);
  const before = await saved();

  expect(await run()).toEqual({
    exitCode: 0,
    stdout: `{"ref":"${id.slice(0, 8)}","was":"paid"}\n`,
    stderr: expect.stringContaining("The job waits now"),
  });
  expect(ask.mock.calls).toEqual([
    ["The whole ID of the order: "],
    [expect.stringMatching(/as paid\. It has a Checkout session\..*Type yes: $/su)],
  ]);
  expect(syncs().map(({ input, status }) => ({ input, status }))).toEqual([
    { input: JSON.stringify({ kind: "checkout-session", id: `cs_${id}` }), status: "waiting" },
  ]);
  expect(await saved()).toEqual(before);
});

it("asks only for the ID with --yes", async () => {
  const { ask, run, syncs } = await setup((id) => [id]);

  expect(await run([COMMAND, "--yes"])).toMatchObject({ exitCode: 0 });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(syncs()).toHaveLength(1);
});

it.each([
  ["no", 1, "Nothing changed."],
  ["YES", 1, "Nothing changed."],
  [undefined, 2, "Nobody answered"],
])("adds nothing after the answer %j", async (answer, exitCode, why) => {
  const { run, syncs } = await setup((id) => (answer === undefined ? [id] : [id, answer]));

  expect(await run()).toEqual({ exitCode, stdout: "", stderr: expect.stringContaining(why) });
  expect(syncs()).toEqual([]);
});

it.each([
  [[], "\n"],
  [[""], ""],
  [["  "], ""],
])("ends with 2 when stdin gives %j", async (typed, lineBreak) => {
  const { run, syncs } = await setup(() => typed);

  expect(await run([COMMAND, "--yes"])).toEqual({
    exitCode: 2,
    stdout: "",
    stderr: `${lineBreak}No order ID came on stdin, so nothing changed.\n`,
  });
  expect(syncs()).toEqual([]);
});

it("takes no ID as an argument, and does not repeat it", async () => {
  const { ask, id, run, syncs } = await setup((whole) => [whole, "yes"]);
  const { exitCode, stdout, stderr } = await run([COMMAND, id, "--yes"]);

  expect({ exitCode, stdout }).toEqual({ exitCode: 2, stdout: "" });
  expect(stderr).toContain("the order ID on stdin");
  expect(stderr).not.toContain(id);
  expect(ask).not.toHaveBeenCalled();
  expect(syncs()).toEqual([]);
});

it("shows nothing of an error, which can hold a secret and an address", async () => {
  const { run } = await setup((id) => [id]);

  const { exitCode, stdout, stderr } = await run([COMMAND, "--yes"], {
    ok: true,
    run: () => Promise.reject(new Error("https://owner:Sesame@kite.example refused ana@b.example")),
  });

  expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
  expect(stderr).toContain("It did not finish.");
  expect(stderr).not.toMatch(/Sesame|kite|ana@/u);
});
