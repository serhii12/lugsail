import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { builtProgram } from "../support/own-server-program.ts";
import { createPostgres } from "../support/postgres.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const { serve } = builtProgram();

describe("the jobs in the program of the own server", () => {
  it("has the addresses of orders and jobs, on its own database", async () => {
    const { ask } = await serve();
    const id = "x".repeat(43);

    const answers = await Promise.all(
      ["orders", "jobs"].map(async (kind) => (await ask(`/api/public/${kind}?id=${id}`)).json()),
    );

    expect(answers).toMatchObject([{ code: "not-found" }, { code: "not-found" }]);
  });

  it("runs the jobs by itself, and logs each one", async () => {
    // Its own, because each job starts once in its period on a database.
    const fresh = await createPostgres();
    const { child, ended, output } = await serve(fresh.app);

    await vi.waitFor(() => expect(output()).toContain('"job_name":"purge_sessions"'), {
      timeout: 10_000,
    });
    child.kill("SIGTERM");

    const end = await ended;

    await fresh.dispose();
    expect([end, output().includes("run-broke")]).toEqual([0, false]);
  });

  it("lets a job step end when it is stopped, before the database closes", async () => {
    const fresh = await createPostgres();
    const free = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();

    // The purge of the sessions waits for this.
    const holder = withConnection(fresh.owner, (sql) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`LOCK TABLE sessions`;
          locked.resolve();
          yield* Effect.promise(() => free.promise);
        }),
      ),
    );

    await locked.promise;

    const { child, ended, output, ask } = await serve(fresh.app);

    await vi.waitFor(
      async () =>
        expect(
          await withConnection(
            fresh.superuser,
            (sql) => sql`SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          ),
        ).not.toEqual([]),
      { timeout: 10_000 },
    );
    child.kill("SIGTERM");
    await vi.waitFor(() => expect(ask("/up")).rejects.toThrow("fetch failed"), {
      timeout: 10_000,
    });
    free.resolve();
    await holder;

    const end = await ended;

    await fresh.dispose();
    expect(end).toBe(0);
    expect(output()).toMatch(/"job_name":"purge_sessions".*"job_outcome":"done"/u);
  });
});
