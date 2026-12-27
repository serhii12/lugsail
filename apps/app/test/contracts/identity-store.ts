import { Effect, Exit, Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { Auth, IdentityStore } from "../../src/server/business/auth/auth.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import { UserId } from "../../src/server/foundation/ids.ts";

const CALLS = 20;

const identity = (issuer = "https://login.harbor.example/") => ({
  issuer,
  subject: `person|${crypto.randomUUID()}`,
});

// Each call gets its own services, as each request does. They must reach the same rows.
export const identityStoreContract = (services: () => Layer.Layer<IdentityStore>) => {
  const userOf = (
    who: ReturnType<typeof identity>,
    mayMake: boolean,
    store: Layer.Layer<IdentityStore> = services(),
  ) =>
    Effect.runPromise(
      Auth.use((auth) => auth.userOf(who, mayMake)).pipe(
        Effect.map(Option.getOrNull),
        Effect.provide(authLayer.pipe(Layer.provide([store, memorySessionStore()]))),
      ),
    );

  describe("the user of an identity", () => {
    it("is one user, also when the first calls come at once", async () => {
      const who = identity();
      const atOnce = await Promise.all(Array.from({ length: CALLS }, () => userOf(who, true)));

      expect(atOnce[0]).toEqual(expect.any(String));
      expect(new Set([...atOnce, await userOf(who, true), await userOf(who, false)]).size).toBe(1);
    });

    it("is another one for the same subject at another issuer", async () => {
      const here = identity();
      const there = { ...here, issuer: "https://login.quay.example/" };
      const noSlash = { ...here, issuer: "https://login.harbor.example" };
      const otherCase = { ...here, subject: here.subject.toUpperCase() };

      // One after another, so that each one can see the rows before it.
      const users = [
        await userOf(here, true),
        await userOf(there, true),
        await userOf(noSlash, true),
        await userOf(otherCase, true),
      ];

      expect(new Set(users).size).toBe(4);
    });

    it("is nobody when none may be made, and then nothing is saved", async () => {
      const who = identity();

      expect([await userOf(who, false), await userOf(who, false)]).toEqual([null, null]);
    });

    it("is found again with no write", async () => {
      const who = identity();
      const made = await userOf(who, true);

      const readOnly = Layer.effect(IdentityStore)(
        IdentityStore.use(({ find }) =>
          Effect.succeed({
            find,
            make: () => Effect.die(new Error("A known identity was written.")),
          }),
        ),
      ).pipe(Layer.provide(services()));

      expect(await userOf(who, true, readOnly)).toBe(made);
    });

    it("stays the first one when another is offered", async () => {
      const who = identity();
      const made = await userOf(who, true);
      const candidate = UserId.make(crypto.randomUUID());

      const kept = await Effect.runPromise(
        IdentityStore.use((store) => store.make(who, candidate)).pipe(Effect.provide(services())),
      );

      expect(kept).toBe(made);
      expect(await userOf(who, false)).toBe(made);
    });

    it("is never someone who has a first identity already", async () => {
      const who = identity();
      const made = await userOf(who, true);

      const second = await Effect.runPromiseExit(
        IdentityStore.use((store) =>
          store.make(identity(), Option.getOrThrow(Option.fromNullishOr(made))),
        ).pipe(Effect.provide(services())),
      );

      expect(Exit.isFailure(second)).toBe(true);
      expect(await userOf(who, false)).toBe(made);
    });
  });
};
