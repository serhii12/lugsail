import { Effect, Layer, Option } from "effect";
import { expect, it, vi } from "vite-plus/test";

import { type Io, type OnDatabase, operate, Repairable } from "../../hosting/operator.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import { memoryJobStore } from "../../src/server/business/jobs/internal/stores/memory.ts";
import type { JobStore } from "../../src/server/business/jobs/store.ts";
import { userNamed } from "../support/people.ts";

const COMMAND = "sign-out-everyone";

// One person is signed in.
const setup = async (answer?: string) => {
  const store = Layer.merge(memorySessionStore(), memoryJobStore());
  const session = { idHash: "one", userId: userNamed("ana"), createdAt: 1, lastSeenAt: 1 };

  const inStore = <A>(program: Effect.Effect<A, never, SessionStore | JobStore>): Promise<A> =>
    Effect.runPromise(Effect.provide(program, store));

  await inStore(
    SessionStore.use(({ insert }) => insert(session, { sessionHash: null, idHashes: [] })),
  );

  const ask = vi.fn<Io["ask"]>(async () => answer);
  const reached: OnDatabase = { ok: true, run: inStore };

  return {
    ask,
    run: (args: ReadonlyArray<string>, onDatabase: OnDatabase = reached) =>
      operate({ args, ask }, onDatabase),
    isSignedIn: async () =>
      Option.isSome(await inStore(SessionStore.use(({ find }) => find("one")))),
  };
};

it("says what it will do, and does it after a typed yes", async () => {
  const { ask, run, isSignedIn } = await setup(" yes ");

  expect(await run([COMMAND])).toMatchObject({
    exitCode: 0,
    stdout: '{"sessions":1,"signIns":0,"accessTokens":"valid-until-they-expire"}\n',
  });
  expect(ask.mock.calls).toEqual([[expect.stringMatching(/signs out everyone.*Type yes: $/su)]]);
  expect(await isSignedIn()).toBe(false);
});

it("lets no waiting sign-in end in a session behind the last step", async () => {
  const store = memorySessionStore();
  const session = { idHash: "late", userId: userNamed("ana"), createdAt: 1, lastSeenAt: 1 };
  const waiting = { state: "s", nonce: "n", codeVerifier: "v", returnTo: "/", expiresAt: 1 };

  // The person comes back from the provider right after each step.
  const racing = Layer.effect(SessionStore)(
    SessionStore.use((real) =>
      Effect.succeed({
        ...real,
        removeSome: (atMost: number) =>
          Effect.tap(real.removeSome(atMost), () =>
            Effect.flatMap(real.takeAttempt(waiting.state), (attempt) =>
              Option.isSome(attempt)
                ? real.insert(session, { sessionHash: null, idHashes: [] })
                : Effect.void,
            ),
          ),
      }),
    ),
  ).pipe(Layer.provide(store));

  await Effect.runPromise(
    SessionStore.use(({ saveAttempt }) => saveAttempt(waiting, 0)).pipe(Effect.provide(store)),
  );

  const { stdout } = await operate(
    { args: [COMMAND, "--yes"], ask: async () => undefined },
    {
      ok: true,
      run: (program) => Effect.runPromise(Effect.provide(program, [racing, memoryJobStore()])),
    },
  );

  const late = await Effect.runPromise(
    SessionStore.use(({ find }) => find(session.idHash)).pipe(Effect.provide(store)),
  );

  expect(JSON.parse(stdout)).toMatchObject({ sessions: 0, signIns: 1 });
  expect(Option.isNone(late)).toBe(true);
});

it("asks nobody with --yes", async () => {
  const { ask, run, isSignedIn } = await setup();

  expect(await run([COMMAND, "--yes"])).toMatchObject({ exitCode: 0 });
  expect(ask).not.toHaveBeenCalled();
  expect(await isSignedIn()).toBe(false);
});

it.each([
  ["no", 1, "Nothing changed."],
  ["", 1, "Nothing changed."],
  ["YES", 1, "Nothing changed."],
  [undefined, 2, "Nobody answered"],
])("changes nothing after the answer %j", async (answer, exitCode, why) => {
  const { run, isSignedIn } = await setup(answer);

  expect(await run([COMMAND])).toEqual({
    exitCode,
    stdout: "",
    stderr: expect.stringContaining(why),
  });
  expect(await isSignedIn()).toBe(true);
});

it.each([[[]], [["--yes"]], [["sign-out"]], [[COMMAND, "--force"]], [[COMMAND, "--yes", "ana"]]])(
  "refuses the arguments %j before it asks",
  async (args) => {
    const { ask, run, isSignedIn } = await setup("yes");

    expect(await run(args)).toMatchObject({ exitCode: 2, stdout: "" });
    expect(ask).not.toHaveBeenCalled();
    expect(await isSignedIn()).toBe(true);
  },
);

it("does not ask when it cannot reach the database, and says why", async () => {
  const { ask, run } = await setup("yes");

  expect(await run([COMMAND], { ok: false, problem: "No way in." })).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "No way in.\n",
  });
  expect(ask).not.toHaveBeenCalled();
});

it("shows nothing of an error, which can hold a secret and an address", async () => {
  const { run } = await setup();

  const error = new Error("https://owner:Sesame@kite.example refused ana@b.example", {
    cause: new Error("Sesame"),
  });

  const { exitCode, stdout, stderr } = await run([COMMAND, "--yes"], {
    ok: true,
    run: () => Promise.reject(error),
  });

  expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
  expect(stderr).toContain("It did not finish.");
  expect(stderr).not.toMatch(/Sesame|kite|ana@/u);
});

it("shows the one sentence of an error that a person can repair, and nothing of its cause", async () => {
  const { run } = await setup();

  const error = new Repairable("Give the token one more right.", {
    cause: new Error("https://owner:Sesame@kite.example refused ana@b.example"),
  });

  const { exitCode, stdout, stderr } = await run([COMMAND, "--yes"], {
    ok: true,
    run: () => Promise.reject(error),
  });

  expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
  expect(stderr).toMatch(/^It did not finish\..*\nGive the token one more right\.\n$/u);
  expect(stderr).not.toMatch(/Sesame|kite|ana@/u);
});
