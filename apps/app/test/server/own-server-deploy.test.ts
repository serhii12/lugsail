import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

import { withConnection } from "../../database/postgres/connect.ts";
import { migrationFiles } from "../../database/postgres/migrations.ts";
import { deployProblems } from "../../hosting/own-server/deploy-rules.ts";
import type { SECRETS } from "../../hosting/own-server/env.ts";
import {
  BOT_CHECK,
  EMAIL,
  PAYMENTS,
  PRODUCTION_ORIGIN,
  SIGN_IN,
  type SignInProvider,
} from "../../settings.ts";
import { kitFile } from "../support/own-server-files.ts";
import { createPostgres } from "../support/postgres.ts";

const kamal = parse(kitFile("config/deploy.yml"));

const CALLERS = ["deploy", "rollback", "restore-drill"] as const;

// The template and a new project keep them here, and docs/deploy.md moves them.
const callerText = (name: string): string => {
  const active = join(import.meta.dirname, "../../../../.github/workflows", `${name}.yml`);

  return existsSync(active)
    ? readFileSync(active, "utf8")
    : kitFile(`deploy-workflows/${name}.yml`);
};

describe("the files of the deploy kit", () => {
  it("give the container every secret that the app needs, and no other", () => {
    // It does not compile without each secret that the server reads.
    const isOn: Record<(typeof SECRETS)[number], boolean> = {
      AUTH_CLIENT_SECRET: SIGN_IN !== null,
      TURNSTILE_SECRET_KEY: BOT_CHECK,
      RESEND_API_KEY: EMAIL !== null,
      STRIPE_SECRET_KEY: PAYMENTS !== null,
      STRIPE_WEBHOOK_SECRET: PAYMENTS !== null,
    };

    const needed = Object.entries(isOn).flatMap(([name, on]) => (on ? [name] : []));

    expect(kamal.env.secret).toEqual(["DATABASE_URL", "DATABASE_CA", ...needed]);
  });

  it("pass each secret on by its name, and never the URL of the owner", () => {
    const lines = kitFile(".kamal/secrets").split("\n");

    const used: ReadonlyArray<string> = [
      ...kamal.env.secret,
      ...kamal.accessories.backup.env.secret,
      ...kamal.registry.password,
      ...Object.values(kamal.proxy.ssl),
    ];

    const names = used.map((name) => name.split(":").at(-1) ?? "");

    expect(names.filter((name) => !lines.includes(`${name}=$${name}`))).toEqual([]);
    expect(lines.filter((line) => /^[^#]*MIGRATE/u.test(line))).toEqual([]);
  });

  it("run the app with a file system that it cannot write, and no right of the system", () => {
    expect(kamal.servers.web.options).toMatchObject({
      "read-only": true,
      "cap-drop": "ALL",
      "security-opt": "no-new-privileges:true",
    });
  });

  it("name the same address as the settings", () => {
    const urls = CALLERS.flatMap((name) => /app_url: (\S+)/u.exec(callerText(name))?.[1] ?? []);

    expect([`https://${kamal.proxy.host}`, ...urls]).toEqual([
      PRODUCTION_ORIGIN,
      PRODUCTION_ORIGIN,
      PRODUCTION_ORIGIN,
    ]);
  });
});

describe("the newest migration that the kit reads", () => {
  let database: Awaited<ReturnType<typeof createPostgres>>;

  beforeAll(async () => {
    database = await createPostgres();
  });

  afterAll(() => database.dispose());

  it("is the last file, by the number at its start", async () => {
    const { clear } = kamal.accessories.backup.env;

    const decode = Schema.decodeUnknownSync(
      Schema.Tuple([Schema.Struct({ newest: Schema.String })]),
    );

    // The query of the kit.
    const [{ newest }] = await withConnection(database.app, (sql) =>
      Effect.map(
        sql`SELECT max(${sql(clear.MIGRATIONS_COLUMN)})::text AS newest
            FROM ${sql(clear.MIGRATIONS_SCHEMA)}.${sql(clear.MIGRATIONS_TABLE)}`,
        (rows) => decode(rows),
      ),
    );

    expect(newest).toBe(migrationFiles().at(-1)?.name);
    // What the kit accepts, and the number that it compares.
    expect(newest).toMatch(/^\d{4}[A-Za-z0-9_.:-]*$/u);
  });
});

describe("the hook before a deploy", () => {
  let folder: string;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "hook-"));

    const stubs = {
      ruby: "echo ghcr.io/acme/app prod-1 deploy",
      "ssh-keygen": "exit 0",
      docker: `printf '%s\\n' "$@" "url=$DATABASE_URL" "ca=$DATABASE_CA" > "${folder}/called"`,
    };

    for (const [name, script] of Object.entries(stubs)) {
      writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
      chmodSync(join(folder, name), 0o755);
    }

    writeFileSync(join(folder, "hook"), kitFile(".kamal/hooks/pre-deploy"));
  });

  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const runHook = (env: Readonly<Record<string, string>>) => {
    rmSync(join(folder, "called"), { force: true });

    const { status, stderr } = spawnSync("bash", [join(folder, "hook")], {
      encoding: "utf8",
      env: {
        PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        KAMAL_VERSION: "abc",
        ...env,
      },
    });

    const asked = existsSync(join(folder, "called"));

    return { status, stderr, call: asked ? readFileSync(join(folder, "called"), "utf8") : null };
  };

  it("migrates as the owner, with the certificate, and names no secret in the command", () => {
    const { status, call } = runHook({
      MIGRATE_DATABASE_URL: "postgres://owner",
      DATABASE_URL: "postgres://app",
      DATABASE_CA: "a certificate",
    });

    expect(status).toBe(0);
    expect(call).toContain("-e\nDATABASE_URL\n-e\nDATABASE_CA\nghcr.io/acme/app:abc\nmigrate\n");
    expect(call).toContain("--read-only\n--cap-drop\nALL\n");
    expect(call).toContain("url=postgres://owner\nca=a certificate\n");
  });

  it.each(["MIGRATE_DATABASE_URL", "DATABASE_CA"])("stops the deploy with no %s", (name) => {
    const env = { MIGRATE_DATABASE_URL: "postgres://owner", DATABASE_CA: "a", [name]: "" };
    const { status, stderr, call } = runHook(env);

    expect([status, call]).toEqual([1, null]);
    expect(stderr).toContain(`${name} is empty`);
  });
});

describe("the check before a deploy", () => {
  const PROVIDER: SignInProvider = {
    issuer: "https://login.harbor.dev/",
    jwksUrl: "https://login.harbor.dev/keys",
    audience: "harbor-api",
    clientId: "harbor",
    idTokenAlgorithm: "RS256",
    registration: "open",
  };

  // The mistake is in the second one, because a check of the first is not enough.
  const withSecond = (change: Partial<SignInProvider>) => ({
    signIn: [
      PROVIDER,
      { ...PROVIDER, issuer: "https://login.quay.dev/", registration: "linked", ...change },
    ] as const,
  });

  const FINISHED = {
    origin: "https://harbor.dev",
    ...withSecond({}),
    kamal: { image: "acme/harbor", proxy: { host: "harbor.dev" } },
    callers: {
      "deploy.yml": { jobs: { deploy: { with: { app_url: "https://harbor.dev" } } } },
      "restore-drill.yml": { jobs: { drill: { with: { app: "harbor" } } } },
    },
  };

  it("passes when all is filled in", () => {
    expect(deployProblems(FINISHED)).toEqual([]);
  });

  it.each([
    [
      "a placeholder of the kit",
      { kamal: { ...FINISHED.kamal, image: "<owner>/harbor" } },
      "<owner>",
    ],
    ["another host", { kamal: { proxy: { host: "harbor.app" } } }, "proxy.host"],
    [
      "an address with a path",
      { origin: "https://harbor.dev/" },
      "must be an https origin with no path",
    ],
    ["workflows that are off", { callers: { "deploy.yml": null } }, "deploy.yml does not exist"],
    [
      "another address in a workflow",
      { callers: { "deploy.yml": { jobs: { a: { with: { app_url: "https://harbor.app" } } } } } },
      "app_url",
    ],
    [
      "the client ID as audience",
      withSecond({ audience: "harbor" }),
      "AUTH_PROVIDERS[1].audience, from settings.ts, must differ",
    ],
    [
      "a provider with no https",
      withSecond({ issuer: "http://login.quay.dev/" }),
      "AUTH_PROVIDERS[1].issuer, from settings.ts, must be a real https address",
    ],
    [
      "an issuer that is there already, but for its last slash",
      withSecond({ issuer: "https://login.harbor.dev" }),
      "AUTH_PROVIDERS[1].issuer, from settings.ts, is the issuer of another provider too",
    ],
    [
      "the fake provider of the local modes",
      withSecond({ issuer: "https://idp.e2e/" }),
      "AUTH_PROVIDERS[1].issuer, from settings.ts, must be a real https address",
    ],
    [
      "fake keys",
      withSecond({ jwksUrl: "https://idp.e2e/jwks" }),
      "AUTH_PROVIDERS[1].jwksUrl, from settings.ts, must be a real https address",
    ],
    [
      "a placeholder in the second provider",
      withSecond({ issuer: `https://login.${["example", "com"].join(".")}/` }),
      "SIGN_IN in settings.ts still has the placeholder",
    ],
  ])("fails with %s", (_case, change, message) => {
    expect(deployProblems({ ...FINISHED, ...change }).join("\n")).toContain(message);
  });
});
