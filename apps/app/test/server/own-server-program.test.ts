import { spawn } from "node:child_process";
import { Agent, request as startRequest } from "node:http";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { dropDatabase } from "../../database/postgres/local-databases.ts";
import { ownerUrl } from "../../database/postgres/local.ts";
import { limitsFor } from "../../hosting/limits.ts";
import { PAYMENTS } from "../../settings.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { MCP_CLIENT_MARKS } from "../support/mcp-client-marks.ts";
import { postTo, readResult } from "../support/mcp.ts";
import { startCollector } from "../support/own-server-collector.ts";
import { APP_DIR, builtProgram, COMMIT } from "../support/own-server-program.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const { start, startWith, serve, keep, copy, code, database } = builtProgram();

describe("the dev server", () => {
  it("runs the server beside the pages", async () => {
    let output = "";

    const child = spawn(
      join(APP_DIR, "node_modules/.bin/vp"),
      ["dev", "--mode", "dev", "--host", "127.0.0.1", "--port", "0"],
      { cwd: copy(), env: { ...process.env, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "ignore"] },
    );

    keep(child);
    child.stdout.on("data", (chunk) => (output += String(chunk)));

    const origin = await vi.waitFor(
      () => {
        const found = /http:\/\/127\.0\.0\.1:\d+/u.exec(output)?.[0];

        expect(found).toBeDefined();

        return found ?? "";
      },
      { timeout: 20_000 },
    );

    const [version, page] = await Promise.all([fetch(`${origin}/version.json`), fetch(origin)]);

    expect(await version.json()).toEqual({ sha: "unknown" });
    expect(page.status).toBe(200);
  });
});

describe("the program of the own server", () => {
  it("answers a deploy kit, the API, the files and the pages", async () => {
    const { ask } = await serve();

    const [up, version, api, page, missing] = await Promise.all(
      ["/up", "/version.json", "/api/health/live", "/es/", "/nothing"].map(ask),
    );

    expect([up?.status, api?.status, page?.status, missing?.status]).toEqual([200, 200, 200, 404]);
    expect(await version?.json()).toEqual({ sha: COMMIT });
    expect(up?.headers.get("keep-alive")).toBe("timeout=65");
    expect(await page?.text()).toContain('lang="es"');
  });

  it("gives an agent its tools at the MCP door, and runs one", async () => {
    const { port } = await serve();
    const origin = `http://127.0.0.1:${port}`;
    const id = newPublicId();

    const order = await postTo(origin, "tools/call", { name: "read_order", arguments: { id } });

    expect(await (await postTo(origin, "tools/list")).text()).toContain('"read_order"');
    expect(await readResult(order)).toMatchObject({ isError: true, value: { code: "not-found" } });
  });

  it("keeps a hashed file in the browser for a year, however its address is written", async () => {
    const { ask } = await serve();
    const script = /src="(\/assets\/[^"]+)"/u.exec(await (await ask("/signin")).text())?.[1] ?? "";
    const coded = script.replace("/a", "/%61");
    const answers = await Promise.all([script, coded, "/assets/none.js"].map(ask));

    expect(answers.map(({ status, headers }) => [status, headers.get("cache-control")])).toEqual([
      [200, "public, max-age=31536000, immutable"],
      [200, "public, max-age=31536000, immutable"],
      [404, "no-store"],
    ]);
  });

  it("limits each visitor by the address that the proxies saw", async () => {
    const { port } = await serve();

    const agent = new Agent({ keepAlive: true, maxSockets: 8 });

    const call = (visitor: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const forwarded = `${crypto.randomUUID()}, ${visitor}, 198.51.100.1`;

        const request = startRequest(
          {
            agent,
            port,
            host: "127.0.0.1",
            path: "/api/public/none",
            headers: { "x-forwarded-for": forwarded },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );

        request.once("error", reject);
        request.end();
      });

    const { limit } = limitsFor("production").API_LIMITER;
    const answers = await Promise.all(Array.from({ length: limit + 1 }, () => call("203.0.113.7")));

    expect(answers.filter((status) => status === 429)).toHaveLength(1);
    expect(await call("203.0.113.8")).toBe(404);
    agent.destroy();
  });

  it("keeps running when the database is away, and is not ready", async () => {
    const { ask } = await serve("postgres://app:Sesame@127.0.0.1:1/none");
    const [up, page] = await Promise.all([ask("/up"), ask("/")]);

    expect([up.status, page.status]).toEqual([503, 200]);
  });

  it("finishes the request that it has when it is stopped, and then ends well", async () => {
    const { child, ended, port, output } = await serve();

    const request = startRequest({
      port,
      host: "127.0.0.1",
      path: "/api/events/named",
      method: "POST",
      headers: { "content-type": "application/json", expect: "100-continue" },
    });

    const status = new Promise<number | undefined>((resolve, reject) => {
      request.once("error", reject);
      request.once("response", (response) => {
        response.resume();
        resolve(response.statusCode);
      });
    });

    const asked = new Promise((resolve) => {
      request.once("continue", () => resolve("asked"));
    });

    request.flushHeaders();
    expect(await Promise.race([asked, status])).toBe("asked");

    child.kill("SIGTERM");
    await vi.waitFor(
      () => expect(fetch(`http://127.0.0.1:${port}/up`)).rejects.toThrow("fetch failed"),
      {
        timeout: 10_000,
      },
    );
    request.end('{"name":"page_viewed","page":"/"}');

    expect(await status).toBe(204);
    expect([await ended, output().includes('"level":"error"')]).toEqual([0, false]);
  });

  it("sends traces to the collector that its environment names", async () => {
    const collector = await startCollector();

    const { child, ended, ask } = await serve(database().app, {
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
    });

    await ask("/api/health/ready");
    child.kill("SIGTERM");
    await ended;
    collector.stop();

    expect(collector.spans().map(({ name }) => name)).toContain("GET");
  });

  it("applies migrations with one command, and a second run finds none", async () => {
    const empty = `lugsail_test_${crypto.randomUUID().replaceAll("-", "")}`;

    await withConnection(ownerUrl("postgres"), (sql) => sql`CREATE DATABASE ${sql(empty)}`);

    const first = start("migrate", { DATABASE_URL: ownerUrl(empty) });
    const firstEnd = await first.ended;
    const second = start("migrate", { DATABASE_URL: ownerUrl(empty) });
    const secondEnd = await second.ended;

    await dropDatabase(empty);
    expect([firstEnd, secondEnd]).toEqual([0, 0]);
    expect(first.output()).toContain("Applied 0001_init.sql");
    expect(second.output()).toBe("No new migrations.\n");
  });

  it("says what is wrong and nothing of an address, when it cannot start or migrate", async () => {
    const none = start("serve", {});

    expect(await none.ended).toBe(1);
    expect(none.output()).toContain("DATABASE_URL has no value");

    const wrong = start("migrate", { DATABASE_URL: "postgres://owner:Sesame@kite.invalid/app" });

    expect(await wrong.ended).toBe(1);
    expect(wrong.output()).toContain("Cannot connect to Postgres");
    expect(wrong.output()).not.toMatch(/Sesame|kite/u);
  });

  it("signs out everyone with one command, and only after a yes", async () => {
    const env = { DATABASE_URL: database().app };

    await withConnection(
      env.DATABASE_URL,
      (sql) => sql`INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
        VALUES ('one', 'ana', now(), now()), ('two', 'raj', now(), now())`,
    );

    const nobody = start("sign-out-everyone", env);

    expect(await nobody.ended).toBe(2);
    expect(nobody.stdout()).toBe("");
    expect(nobody.output()).toContain("Nobody answered, so nothing changed.");

    const agreed = start("sign-out-everyone", env, "--yes");

    expect(await agreed.ended).toBe(0);
    expect(JSON.parse(agreed.stdout())).toEqual({
      sessions: 2,
      signIns: 0,
      accessTokens: "valid-until-they-expire",
    });
  });

  it("runs a failed job again with one command, and the ID comes on stdin", async () => {
    const env = { DATABASE_URL: database().app };
    const id = newPublicId();

    await withConnection(env.DATABASE_URL, (sql) =>
      Effect.andThen(
        sql`INSERT INTO jobs (id, name, cause, input, run_after, created_at)
            VALUES (${id}, 'gone_job', 'one', '{}', now(), now())`,
        Effect.andThen(
          sql`INSERT INTO job_steps (job_id, position, name, timeout_ms, tries, first_tried_at)
              VALUES (${id}, 0, 'send_it', 1000, 8, now() - interval '2 days')`,
          Effect.andThen(
            sql`UPDATE jobs SET status = 'running', runner = gen_random_uuid(), lease_until = now()
                WHERE id = ${id}`,
            sql`UPDATE jobs SET status = 'failed', runner = NULL, lease_until = NULL,
                failure = 'gone', finished_at = now() WHERE id = ${id}`,
          ),
        ),
      ),
    );

    const none = startWith("", "run-job-again", env, "--yes");

    expect(await none.ended).toBe(2);
    expect(none.stdout()).toBe("");
    expect(none.output()).toContain("No job ID came on stdin");

    const unanswered = async (typed: string) => {
      const nobody = startWith(typed, "run-job-again", env);

      expect(await nobody.ended).toBe(2);
      expect(nobody.stdout()).toBe("");
      expect(nobody.output()).toContain("can go out twice");
      expect(nobody.output()).toContain("Nobody answered, so nothing changed.");
      expect(nobody.output()).not.toContain(id);
    };

    await unanswered(`${id}\n`);
    await unanswered(id);

    const agreed = startWith(id, "run-job-again", env, "--yes");

    expect(await agreed.ended).toBe(0);
    expect(JSON.parse(agreed.stdout())).toEqual({ ref: id.slice(0, 8), window: "new" });
    expect(agreed.output()).not.toContain(id);

    const twice = startWith(id, "run-job-again", env, "--yes");

    expect(await twice.ended).toBe(1);
    expect(twice.stdout()).toBe("");
    expect(twice.output()).toContain("Only a failed job can run again");
  });

  it("syncs an order with one command, and the ID comes on stdin", async () => {
    const env = { DATABASE_URL: database().app };
    const id = newPublicId();

    await withConnection(env.DATABASE_URL, (sql) =>
      Effect.andThen(
        sql`INSERT INTO orders (id, request_key, action, input, title, page, back_to, amount,
              currency, created_at, makes)
            VALUES (${id}, ${id}, 'buy', 'null', 'Ticket', '/r', '/', 1200, 'usd', now(), '{}')`,
        sql`UPDATE orders SET checkout_session_id = ${`cs_${id}`} WHERE id = ${id}`,
      ),
    );

    const none = startWith("", "sync-order", env, "--yes");

    expect(await none.ended).toBe(2);
    expect(none.output()).toContain("No order ID came on stdin");

    const agreed = startWith(id, "sync-order", env, "--yes");

    expect(await agreed.ended).toBe(0);
    expect(JSON.parse(agreed.stdout())).toEqual({ ref: id.slice(0, 8), was: "open" });
    expect(agreed.output()).not.toContain(id);

    const twice = startWith(id, "sync-order", env, "--yes");

    expect(await twice.ended).toBe(1);
    expect(twice.stdout()).toBe("");
    expect(twice.output()).toContain("still waits or runs for this order");
  });

  it("looks at the arguments of the command before the setting of the database", async () => {
    const wrong = start("sign-out-everyone", {}, "--wrong");

    expect(await wrong.ended).toBe(2);
    expect(wrong.stdout()).toBe("");
    expect(wrong.output()).toBe("Use: sign-out-everyone [--yes]\n");

    const unset = start("sign-out-everyone", {}, "--yes");

    expect(await unset.ended).toBe(1);
    expect(unset.stdout()).toBe("");
    expect(unset.output()).toBe("DATABASE_URL has no value.\n");
  });

  it("says nothing of an address when it cannot sign out everyone", async () => {
    const away = { DATABASE_URL: "postgres://app:Sesame@kite.invalid/app" };
    const { ended, output, stdout } = start("sign-out-everyone", away, "--yes");

    expect(await ended).toBe(1);
    expect(stdout()).toBe("");
    expect(output()).toContain("It did not finish.");
    expect(output()).not.toMatch(/Sesame|kite/u);
  });

  it("has no code of the local modes", () => {
    const marks = [
      "/__e2e/idp",
      "fake-idp-key",
      "idp.e2e",
      "make_local_report",
      "invalid_idempotent_request",
      "Checkout with play money",
      ...MCP_CLIENT_MARKS,
      ...(PAYMENTS === null ? ["stripe-signature", "checkout/sessions", "amount_total"] : []),
    ];

    expect(marks.filter((mark) => code().includes(mark))).toEqual([]);
  });
});
