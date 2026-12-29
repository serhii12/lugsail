import { Effect, Exit } from "effect";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import { operatorStores } from "../../database/d1/cloudflare/composition.ts";
import { SessionStore, type SessionStoreContract } from "../../src/server/business/auth/auth.ts";
import { d1SessionStore } from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { JobStore, type JobStoreContract } from "../../src/server/business/jobs/store.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { OrderStore, type OrderStoreContract } from "../../src/server/business/orders/store.ts";
import type { D1OneByOne } from "../../src/server/foundation/d1.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { claimOf, job } from "../contracts/job-store.ts";
import { moveTo, newOrder } from "../contracts/order-database.ts";
import { userNamed } from "../support/people.ts";

const sent: string[] = [];

const db = (): D1OneByOne => ({
  prepare: (sql) => {
    const all = async () => {
      sent.push(sql);

      return { results: [] };
    };

    return { all, bind: () => ({ all }) };
  },
});

describe("every other method of a store", () => {
  type Others<Store, Mine extends keyof Store> = Readonly<
    Record<Exclude<keyof Store, Mine>, (store: Store) => Effect.Effect<unknown>>
  >;

  const session = { idHash: "x", userId: userNamed("ana"), createdAt: 1, lastSeenAt: 1 };
  const browser = { sessionHash: null, idHashes: [] };

  const ofSessions: Others<SessionStoreContract, "removeSome" | "removeAttempts"> = {
    saveAttempt: (store) =>
      store.saveAttempt(
        { state: "x", nonce: "x", codeVerifier: "x", returnTo: "/", expiresAt: 1 },
        1,
      ),
    takeAttempt: (store) => store.takeAttempt("x"),
    purgeAttempts: (store) => store.purgeAttempts(1),
    insert: (store) => store.insert(session, browser),
    find: (store) => store.find("x"),
    touch: (store) => store.touch("x", 1),
    removeAll: (store) => store.removeAll(browser),
    removeAllOf: (store) => store.removeAllOf(userNamed("ana")),
    removeUnused: (store) => store.removeUnused("x", 1),
    purgeSessions: (store) => store.purgeSessions(1, 1),
  };

  const id = newPublicId();

  const ofJobs: Others<JobStoreContract, "look" | "runAgain"> = {
    add: (store) => store.add([job("x")]),
    find: (store) => store.find(id),
    claim: (store) => store.claim(claimOf("x")),
    record: (store) =>
      store.record(
        {
          id,
          runner: "x",
          step: "x",
          name: "x",
          input: "{}",
          timeoutMs: 1,
          isLast: true,
          tries: 1,
          firstTriedAt: 1,
          made: new Map(),
        },
        { to: "done" },
        1,
      ),
    purge: (store) => store.purge(1),
  };

  const read = { id, version: 1 };

  const ofOrders: Others<OrderStoreContract, "find" | "startAlone"> = {
    open: (store) => Effect.orDie(store.open(newOrder(), 1)),
    findBySession: (store) => store.findBySession("x"),
    findByPayment: (store) => store.findByPayment("x"),
    attach: (store) => store.attach(id, "x"),
    takeTurn: (store) => store.takeTurn(id, 1),
    move: (store) => store.move(read, moveTo("paid"), 1),
    confirm: (store) => store.confirm(read),
    noteSecondPayment: (store) => store.noteSecondPayment(id, "x"),
    savedAddresses: (store) => store.savedAddresses("x"),
    paidPages: (store) => store.paidPages("x"),
    startMail: (store) => store.startMail("x", job("x")),
    startJobs: (store) => store.startJobs([job("x")]),
    takeUnsettled: (store) => store.takeUnsettled(1, 1),
    purge: (store) => store.purge(1),
  };

  type Use = Effect.Effect<unknown, never, SessionStore | JobStore | OrderStore>;

  const methods: ReadonlyArray<readonly [string, Use]> = [
    ...Object.entries(ofSessions).map(([name, use]) => [name, SessionStore.use(use)] as const),
    ...Object.entries(ofJobs).map(([name, use]) => [name, JobStore.use(use)] as const),
    ...Object.entries(ofOrders).map(([name, use]) => [name, OrderStore.use(use)] as const),
  ];

  it.each(methods)("sends nothing over REST: %s", async (_name, use) => {
    const ended = await Effect.runPromiseExit(Effect.provide(use, operatorStores(db())));

    expect(Exit.isFailure(ended)).toBe(true);
    expect(sent).toEqual([]);
  });

  it("has no batch to call", () => {
    expectTypeOf<Extract<keyof D1OneByOne, "batch">>().toEqualTypeOf<never>();
  });

  it("asks for a real binding, so that its batch is one transaction", () => {
    // @ts-expect-error REST has no batch.
    expect(d1JobStore(db())).toBeDefined();
    // @ts-expect-error REST has no batch.
    expect(d1SessionStore(db())).toBeDefined();
    // @ts-expect-error REST has no batch.
    expect(d1OrderStore(db())).toBeDefined();
  });
});
