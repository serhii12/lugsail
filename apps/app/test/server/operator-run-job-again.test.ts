import { Effect, Layer } from "effect";
import { expect, it, vi } from "vite-plus/test";

import { type Io, type OnDatabase, operate } from "../../hosting/operator.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import { holdJob } from "../../src/server/business/jobs/start/memory.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { claimOf, held, job } from "../contracts/job-store.ts";

const COMMAND = "run-job-again";
const HOUR = 60 * 60_000;
const WARNING = /A mail of it can go out twice/u;

// One job that failed, with its first try this long ago. The person types these lines.
const setup = async (typed: (id: string) => ReadonlyArray<string>, { hoursAgo = 1 } = {}) => {
  const rows: JobRows = new Map();
  const services = Layer.merge(memorySessionStore(), memoryJobStore(rows));
  const now = Date.now() - hoursAgo * HOUR;
  const added = job("send_probe", { now, input: '{"to":"ana@b.example"}' });

  await Effect.runPromise(
    JobStore.use((store) =>
      Effect.gen(function* () {
        yield* store.add([added]);
        const runner = yield* held(store.claim(claimOf(added.name, { now })));

        yield* store.record(runner, { to: "failed", failure: "gone" }, now);
      }),
    ).pipe(Effect.provide(services)),
  );

  const lines = [...typed(added.id)];
  const ask = vi.fn<Io["ask"]>(async () => lines.shift());

  const reached: OnDatabase = {
    ok: true,
    run: (program) => Effect.runPromise(Effect.provide(program, services)),
  };

  return {
    id: added.id,
    ref: added.id.slice(0, 8),
    ask,
    asked: () => ask.mock.calls.map(([question]) => question).join("\n"),
    hold: () => holdJob(rows, added.id, now),
    status: () => rows.get(added.id)?.status,
    run: (args: ReadonlyArray<string> = [COMMAND], onDatabase: OnDatabase = reached) =>
      operate({ args, ask }, onDatabase),
  };
};

it("shows the job, asks, and runs it after a typed yes", async () => {
  const { ask, asked, id, ref, run, status } = await setup((whole) => [` ${whole} `, " yes "]);
  const { exitCode, stdout, stderr } = await run();

  expect({ exitCode, stdout }).toEqual({
    exitCode: 0,
    stdout: `{"ref":"${ref}","window":"kept"}\n`,
  });
  expect(stderr).toContain("The job waits now");
  expect(status()).toBe("waiting");
  expect(ask).toHaveBeenCalledTimes(2);
  expect(asked()).toMatch(
    new RegExp(`Job ${ref}, send_probe\\. It is not on hold.*step ask, at 20.*Type yes: $`, "su"),
  );
  expect(asked()).not.toMatch(WARNING);
  // Whoever has the whole ID can read the job, and the input can hold an address.
  expect(stdout + stderr + asked()).not.toContain(id);
  expect(stdout + stderr + asked()).not.toContain("ana@");
});

it.each([
  [22, "kept", false],
  [23, "new", true],
  [100, "new", true],
])(
  "after %i hours, the window is %s and the warning shows: %s",
  async (hoursAgo, window, warns) => {
    const { asked, run } = await setup((id) => [id, "yes"], { hoursAgo });
    const { stdout } = await run();

    expect(JSON.parse(stdout)).toMatchObject({ window });
    expect(WARNING.test(asked())).toBe(warns);
    expect(asked().includes("Look in Resend first, by address, subject and time.")).toBe(warns);
  },
);

it("asks only for the ID with --yes", async () => {
  const { ask, run, status } = await setup((id) => [id]);

  expect(await run([COMMAND, "--yes"])).toMatchObject({ exitCode: 0 });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(status()).toBe("waiting");
});

it.each([
  ["no", 1, "Nothing changed."],
  ["", 1, "Nothing changed."],
  ["YES", 1, "Nothing changed."],
  [undefined, 2, "Nobody answered"],
])("changes nothing after the answer %j", async (answer, exitCode, why) => {
  const { run, status } = await setup((id) => (answer === undefined ? [id] : [id, answer]));

  expect(await run()).toEqual({ exitCode, stdout: "", stderr: expect.stringContaining(why) });
  expect(status()).toBe("failed");
});

it("ends with 2 when no ID comes", async () => {
  const { run } = await setup(() => []);

  expect(await run([COMMAND, "--yes"])).toEqual({
    exitCode: 2,
    stdout: "",
    stderr: expect.stringContaining("No job ID came on stdin"),
  });
});

it("takes no ID as an argument, and does not repeat it", async () => {
  const { ask, id, run, status } = await setup((whole) => [whole, "yes"]);
  const { exitCode, stdout, stderr } = await run([COMMAND, id, "--yes"]);

  expect({ exitCode, stdout }).toEqual({ exitCode: 2, stdout: "" });
  expect(stderr).toContain("the job ID on stdin");
  expect(stderr).not.toContain(id);
  expect(ask).not.toHaveBeenCalled();
  expect(status()).toBe("failed");
});

it("does not ask when it cannot reach the database, and says why", async () => {
  const { ask, run } = await setup((id) => [id, "yes"]);

  expect(await run([COMMAND], { ok: false, problem: "No way in." })).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "No way in.\n",
  });
  expect(ask).not.toHaveBeenCalled();
});

it("refuses an unknown ID, a job on hold and one that runs again already", async () => {
  const other = newPublicId();
  const unknown = await setup(() => [other]);
  const onHold = await setup((id) => [id]);
  const twice = await setup((id) => [id, "yes", id]);

  onHold.hold();
  await twice.run();

  const answers = [await unknown.run(), await onHold.run(), await twice.run()];

  expect(answers).toEqual([
    { exitCode: 1, stdout: "", stderr: expect.stringContaining("No job has this ID") },
    { exitCode: 1, stdout: "", stderr: expect.stringContaining("This job is on hold") },
    { exitCode: 1, stdout: "", stderr: expect.stringContaining("Only a failed job") },
  ]);

  const said = answers.map(({ stderr }) => stderr).join("");

  expect([other, onHold.id, twice.id].filter((id) => said.includes(id))).toEqual([]);
  expect(onHold.status()).toBe("failed");
});

it("refuses when the order is refunded while the person reads the question", async () => {
  const { ask, hold, id, run, status } = await setup(() => []);

  ask.mockImplementationOnce(async () => id);
  ask.mockImplementationOnce(async () => {
    hold();

    return "yes";
  });

  expect(await run()).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: expect.stringContaining("This job is on hold"),
  });
  expect(status()).toBe("failed");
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
