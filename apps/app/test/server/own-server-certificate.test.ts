import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { type OwnServerEnv, readDatabase, readSettings } from "../../hosting/own-server/env.ts";
import { openServer } from "../../hosting/own-server/server.ts";
import { createApp } from "../../src/server/app/app.ts";
import { readyJobs } from "../../src/server/app/jobs.ts";
import { createCertificate } from "../support/certificate.ts";
import { type Listener, startPostgresListener } from "../support/postgres-listener.ts";

// As the start script of a deploy kit makes it: signed by itself, with a common name only.
const server = createCertificate("localhost", { hasAltName: false });
const other = createCertificate("localhost", { hasAltName: false });

let listener: Listener | undefined;

afterAll(() => {
  server.dispose();
  other.dispose();
});

afterEach(() => {
  listener?.stop();
  listener = undefined;
});

const connect = async (ca: string | undefined, mode = "require") => {
  listener = await startPostgresListener(server);

  const { databaseUrl, databaseCa } = readDatabase({
    DATABASE_URL: `postgres://app-name:Sesame@localhost:${listener.port}/app?sslmode=${mode}`,
    DATABASE_CA: ca,
  });

  // The listener closes after the start of the protocol, so this never works to the end.
  await withConnection(databaseUrl, (sql) => sql`SELECT 1`, databaseCa).catch(() => undefined);

  return { plain: listener.plain(), encrypted: listener.encrypted() };
};

// The pool of the server itself, and not the connection of a script.
const serveOn = async (ca: string) => {
  listener = await startPostgresListener(server);

  const opened = openServer({
    program: {
      mode: "production",
      email: null,
      payments: null,
      jobs: readyJobs,
      appOn: (host) =>
        createApp<OwnServerEnv>({
          ...host,
          signIn: null,
          botCheck: null,
        }),
    },
    settings: readSettings({
      DATABASE_URL: `postgres://app-name:Sesame@localhost:${listener.port}/app?sslmode=require`,
      DATABASE_CA: ca,
    }),
    files: { fetch: () => Promise.resolve(new Response(null, { status: 404 })) },
    tracing: null,
  });

  const { status } = await opened.answer(new Request("http://localhost/up"), "127.0.0.1");

  await opened.close();

  return { status, plain: listener.plain(), encrypted: listener.encrypted() };
};

describe("the certificate of the database", () => {
  it("is what the running server checks", async () => {
    const trusted = await serveOn(server.cert);

    listener?.stop();

    const refused = await serveOn(other.cert);

    expect(trusted.encrypted).toContain("app-name");
    expect(refused).toEqual({ status: 503, plain: "", encrypted: "" });
  });

  it.each([
    ["as it is", server.cert],
    ["with \\n for each line break, as Kamal writes it", server.cert.replaceAll("\n", "\\n")],
  ])("is trusted from DATABASE_CA, %s", async (_case, ca) => {
    const seen = await connect(ca);

    expect(seen.plain).toBe("");
    expect(seen.encrypted).toContain("app-name");
  });

  it.each([
    ["it is not the one in DATABASE_CA", other.cert, "require"],
    ["there is no DATABASE_CA", undefined, "require"],
  ])("stops the connection before the user is sent when %s", async (_case, ca, mode) => {
    expect(await connect(ca, mode)).toEqual({ plain: "", encrypted: "" });
  });

  it("is checked also when the address asks for no encryption", async () => {
    const seen = await connect(server.cert, "disable");

    expect(seen.plain).toBe("");
    expect(seen.encrypted).toContain("app-name");
  });
});
