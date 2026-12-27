// The command line of the image: `serve` answers requests, `migrate` applies new migrations, and
// `sign-out-everyone` and `run-job-again` are for a person.
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { serve as listen } from "@hono/node-server";

import { migrate } from "../../database/postgres/migrations.ts";
import { operatorOn } from "../../database/postgres/operator.ts";
import { ownServerTracing } from "../../src/server/foundation/own-server-tracing.ts";
import { askPerson } from "../ask.ts";
import { type OnDatabase, operate } from "../operator.ts";
import { SERVING } from "../serving.ts";
import { readDatabase, readSettings } from "./env.ts";
import { imageMigrations } from "./image-migrations.ts";
import { openServer, type Program } from "./server.ts";
import { smokeDatabase } from "./smoke.ts";
import { staticFiles } from "./static-files.ts";
import { DRAIN_MS, GIVE_UP_MS, TIMEOUTS } from "./timing.ts";

// The message only. Node would also print the fields of the error, and a URL can be one.
const messageOf = (error: Error): string =>
  JSON.stringify({ level: "error", message: error.message });

const serve = async (program: Program, folder: string): Promise<void> => {
  const settings = readSettings(process.env);
  const migrations = imageMigrations(join(folder, "migrations"));

  // Only without a certificate, which a server in production always has.
  const smokeUrl =
    settings.databaseCa === undefined
      ? await smokeDatabase(settings.databaseUrl, migrations).catch((error: Error) => {
          console.error(messageOf(error));

          return undefined;
        })
      : undefined;

  const opened = openServer({
    program,
    settings: { ...settings, databaseUrl: smokeUrl ?? settings.databaseUrl },
    files: await staticFiles(join(folder, "client"), SERVING),
    tracing:
      settings.collector === undefined
        ? null
        : await ownServerTracing({ ...settings.collector, version: settings.commit }),
  });

  const server = listen(
    {
      port: settings.port,
      serverOptions: TIMEOUTS,
      fetch: (request, { incoming }) => opened.answer(request, incoming.socket.remoteAddress),
    },
    ({ port }) => {
      console.log(JSON.stringify({ message: "listening", port, version: settings.commit }));
      opened.startJobs();
    },
  );

  const stop = async (): Promise<void> => {
    setTimeout(() => process.exit(1), GIVE_UP_MS).unref();

    // `/up` needs no 503 here: Kamal sends the signal after the proxy moved to the new container.
    const closed = new Promise((resolve) => server.close(resolve));

    // A connection that still had a request becomes idle later, and `close` does not look again.
    const sweep = setInterval(
      () => "closeIdleConnections" in server && server.closeIdleConnections(),
      50,
    );

    await Promise.race([
      Promise.all([closed, opened.finishJobs()]),
      sleep(DRAIN_MS, undefined, { ref: false }),
    ]);
    clearInterval(sweep);

    if ("closeAllConnections" in server) {
      server.closeAllConnections();
    }

    await opened.close();
  };

  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
};

const applyMigrations = async (folder: string): Promise<void> => {
  const { databaseUrl, databaseCa } = readDatabase(process.env);

  const applied = await migrate(
    databaseUrl,
    imageMigrations(join(folder, "migrations")),
    databaseCa,
  );

  console.log(applied.length === 0 ? "No new migrations." : `Applied ${applied.join(", ")}.`);
};

// A missing setting is an answer here, so that the command looks at its arguments first.
const operatorDatabase = (): OnDatabase => {
  try {
    const { databaseUrl, databaseCa } = readDatabase(process.env);

    return operatorOn(databaseUrl, databaseCa);
  } catch (error) {
    return { ok: false, problem: error instanceof Error ? error.message : "Unknown error" };
  }
};

const act = async (args: ReadonlyArray<string>): Promise<void> => {
  const { exitCode, stdout, stderr } = await operate(
    // The question goes to stderr, so that stdout holds only the result.
    { args, ask: (question) => askPerson(question, process.stderr) },
    operatorDatabase(),
  );

  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = exitCode;
};

// `folder` has the files of the build: client/ and migrations/.
export const main = async (program: Program, folder: string): Promise<void> => {
  const args = process.argv.slice(2);
  const [command = "serve"] = args;

  try {
    if (command === "serve") {
      await serve(program, folder);
    } else if (command === "migrate") {
      await applyMigrations(folder);
    } else if (command === "sign-out-everyone" || command === "run-job-again") {
      await act(args);
    } else {
      throw new Error(
        `Unknown command "${command}". Use serve, migrate, sign-out-everyone or run-job-again.`,
      );
    }
  } catch (error) {
    console.error(messageOf(error instanceof Error ? error : new Error("Unknown error")));
    process.exitCode = 1;
  }
};
