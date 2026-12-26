import { execFile } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { createCertificate } from "../support/certificate.ts";
import { type Listener, startPostgresListener } from "../support/postgres-listener.ts";

const APP_DIR = join(import.meta.dirname, "../..");

// The scripts load the adapter that package.json picks. These tests are about Postgres, also in a
// project that picked another one.
const WITH_POSTGRES = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({
    resolve: (name, context, next) =>
      next(name.replace(/^#database\\/(.*)$/, "${pathToFileURL(APP_DIR).href}/database/postgres/$1.ts"), context),
  });
`)}`;

const MIGRATE = ["--import", WITH_POSTGRES, "scripts/database.ts", "migrate"];

const COMMANDS = [
  ["migrate", MIGRATE],
  ["deploy:check", ["--import", WITH_POSTGRES, "scripts/deploy-check.ts"]],
] as const;

const runCommand = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>>) =>
  new Promise<{ failed: boolean; output: string }>((resolve) => {
    execFile(
      process.execPath,
      [...args],
      { cwd: APP_DIR, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        resolve({ failed: error !== null, output: stdout + stderr });
      },
    );
  });

// Each value, and the pieces of it that must not come back.
const UNREADABLE = [
  ["a # in the password", "postgres://owner:Sesame#Kite@db.internal:5432/app", ["Sesame", "Kite"]],
  ["digits and a #", "postgres://owner:12345#Kite@db.internal:5432/app", ["12345", "Kite"]],
  ["a / in the password", "postgres://owner:Sesame/Kite@db.internal/app", ["Sesame", "Kite"]],
  ["digits and a /", "postgres://owner:12345/Kite@db.internal/app", ["12345", "Kite"]],
  ["a ? in the password", "postgres://owner:12345?Kite@db.internal/app", ["12345", "Kite"]],
  ["an @ in the password", "postgres://owner:Sesame@Kite@db.internal/app", ["Sesame", "Kite"]],
  ["an @ and a /", "postgres://owner:Sesame@Kite/Moon@db.internal/app", ["Sesame", "Kite", "Moon"]],
  ["a broken % code", "postgres://owner:Sesame%zzKite@db.internal/app", ["Sesame", "Kite"]],
  ["a space in the password", "postgres://owner:Sesame Kite@db.internal/app", ["Sesame", "Kite"]],
  ["a space in the host", "postgres://owner:Sesame#Kite@bad host/db", ["Sesame", "Kite"]],
  ["no scheme", "owner:Sesame@db.internal/app", ["Sesame"]],
  ["another scheme", "Sesame://owner:Kite@db.internal/app", ["Sesame", "Kite"]],
  ["only a password", "Sesame-Kite", ["Sesame", "Kite"]],
  ["a password for a host", "postgres://Sesame/app", ["Sesame"]],
  ["a password for a user", "postgres://Sesame@db.internal/app", ["Sesame"]],
  ["a value cut off in the password", "postgres://owner:Sesame", ["Sesame"]],
  ["a value cut off after the host", "postgres://owner:Sesame@Kite", ["Sesame", "Kite"]],
] as const;

describe("a DATABASE_OWNER_URL that cannot be read", () => {
  describe.each(COMMANDS)("%s", (_command, args) => {
    it.each(UNREADABLE)("prints nothing of a value with %s", async (_name, value, pieces) => {
      const url = `${value}?sslmode=verify-full`;
      const { failed, output } = await runCommand(args, { DATABASE_OWNER_URL: url });

      expect(failed).toBe(true);
      expect(output).toContain("DATABASE_OWNER_URL cannot be read");
      expect(output).toContain("%40");
      expect(pieces.filter((piece) => output.toLowerCase().includes(piece.toLowerCase()))).toEqual(
        [],
      );
    });
  });
});

describe("a DATABASE_OWNER_URL that would not be safe", () => {
  const BASE = "postgres://owner:Sesame@db.invalid/app";

  it.each([
    ["no sslmode", BASE],
    ["encryption without a check", `${BASE}?sslmode=require`],
    ["no encryption", `${BASE}?sslmode=disable`],
    ["a second sslmode that wins", `${BASE}?sslmode=verify-full&sslmode=disable`],
    ["a host that replaces the first", `${BASE}?sslmode=verify-full&host=Kite`],
    ["a database that replaces the first", `${BASE}?sslmode=verify-full&dbname=Kite`],
  ])("is refused by both commands with %s", async (_name, url) => {
    const answers = await Promise.all(
      COMMANDS.map(([, args]) => runCommand(args, { DATABASE_OWNER_URL: url })),
    );

    for (const { failed, output } of answers) {
      expect(failed).toBe(true);
      expect(output).toContain("sslmode=verify-full");
      expect(output).not.toMatch(/Sesame|Kite|db\.invalid/u);
    }
  });
});

describe("a database that cannot be used", () => {
  it("is named by its variable, without its address and without Docker", async () => {
    const { failed, output } = await runCommand(MIGRATE, {
      DATABASE_OWNER_URL: "postgres://owner:Sesame@kite.invalid/app?sslmode=verify-full",
    });

    expect(failed).toBe(true);
    expect(output).toContain("DATABASE_OWNER_URL");
    expect(output).toContain("Cannot connect to Postgres");
    expect(output).not.toMatch(/Sesame|kite|docker/iu);
  });

  it("says how to start it when it is the local one", async () => {
    await expect(
      withConnection("postgres://owner:Sesame@127.0.0.1:1/Kite", (sql) => sql`SELECT 1`),
    ).rejects.toThrow(
      /^Cannot connect to Postgres \(ECONNREFUSED\)\. For local work, run: docker compose up -d --wait$/u,
    );
  });
});

describe("the encryption of the driver", () => {
  const right = createCertificate("localhost");
  const wrong = createCertificate("other.test");

  let listener: Listener | undefined;

  afterAll(() => {
    right.dispose();
    wrong.dispose();
  });

  afterEach(() => {
    listener?.stop();
    listener = undefined;
  });

  const connect = async (certificate: typeof right, query: string, trusted = "") => {
    listener = await startPostgresListener(certificate);

    await runCommand(
      [
        "--input-type=module",
        "-e",
        `import { withConnection } from "./database/postgres/connect.ts";
         await withConnection(process.env.URL, (sql) => sql\`SELECT 1\`).catch(() => {});`,
      ],
      {
        URL: `postgres://owner-name:Sesame@localhost:${listener.port}/app${query}`,
        NODE_EXTRA_CA_CERTS: trusted,
      },
    );

    return listener;
  };

  it("is off with no sslmode, so the start of the session is readable", async () => {
    const seen = await connect(right, "");

    expect(seen.askedForTls()).toBe(false);
    expect(seen.plain()).toContain("owner-name");
  });

  it("refuses a certificate that nobody trusts, before it sends the user", async () => {
    const seen = await connect(right, "?sslmode=verify-full");

    expect(seen.askedForTls()).toBe(true);
    expect(seen.plain() + seen.encrypted()).toBe("");
  });

  it("refuses a trusted certificate for another host", async () => {
    const seen = await connect(wrong, "?sslmode=verify-full", wrong.file);

    expect(seen.askedForTls()).toBe(true);
    expect(seen.encrypted()).toBe("");
  });

  it("accepts a trusted certificate for this host, and sends the user inside TLS", async () => {
    const seen = await connect(right, "?sslmode=verify-full", right.file);

    expect(seen.plain()).toBe("");
    expect(seen.encrypted()).toContain("owner-name");
  });
});
