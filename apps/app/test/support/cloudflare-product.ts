import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import cloudflareConfig from "../../cloudflare.config.ts";
import { CF as REAL_CF } from "../../hosting/cloudflare/cf.ts";
import { FAST_CF_SCRIPT } from "./cloudflare-cf.ts";

const APP = join(import.meta.dirname, "../..");

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

export const finished = (text: string): string =>
  text.replaceAll("example.com", "harbor.invalid").replaceAll(["lug", "sail"].join(""), "harbor");

const PARTS = [
  "scripts",
  "database",
  "hosting",
  "migrations",
  "src",
  "cloudflare.config.ts",
  "settings.ts",
  "package.json",
];

// Every secret that a setting can turn on, so the settings of a project do not matter here.
export const SECRETS = {
  CLOUDFLARE_API_TOKEN: "planted-cloudflare-token",
  AUTH_CLIENT_SECRET: "planted-auth-secret",
  TURNSTILE_SECRET_KEY: "planted-turnstile-secret",
  RESEND_API_KEY: "planted-resend-key",
  STRIPE_SECRET_KEY: ["rk", "live", "planted"].join("_"),
  STRIPE_WEBHOOK_SECRET: ["whsec", "planted"].join("_"),
  STAND_IN_URL: "planted-database-url",
};

interface Answer {
  readonly status: number | null;
  // Both streams, as a person sees them.
  readonly output: string;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Product {
  readonly app: string;
  // The name of its Worker. Each project has its own.
  readonly worker: string;
  readonly git: (...args: ReadonlyArray<string>) => string;
  readonly write: (path: string, text: string) => void;
  // What the stand-in for `cf` does when it runs this command, in Bash. $HERE is its folder, and
  // $SECRETS the file with the secrets. For the commands of a real database it runs after
  // the real `cf`, which wrote $HERE/answer and ended with $STATUS.
  readonly onCf: (command: string, script: string) => void;
  // The versions that answer visitors now.
  readonly live: (...ids: ReadonlyArray<string>) => void;
  // What `cf` lists as the versions of the Worker, as JSON.
  readonly setVersions: (json: string) => void;
  // The last check does not find the version from now on.
  readonly notReady: () => void;
  // The database is not made yet.
  readonly withoutDatabase: () => void;
  // Each program that ran, in order: `build`, `migrate`, `deploy <flags>`, `verify <commit>`,
  // `operate`. Of the commands of a real database, only `create` and `migrations`, which change something.
  readonly calls: () => ReadonlyArray<string>;
  // The environment of that `cf` command.
  readonly envOf: (command: string) => string;
  // The environments of all the times that a command ran this program, one after the other.
  readonly envsOf: (program: "cf" | "git") => string;
  // `first` is a line that comes before the question. `typed` is the answer to it. With none, nobody is
  // there.
  readonly run: (
    script:
      | "deploy-run"
      | "deploy-check"
      | "deploy-github"
      | "deploy-token"
      | "operator"
      | "rollback",
    options?: {
      readonly args?: ReadonlyArray<string>;
      readonly env?: Readonly<Record<string, string>>;
      readonly first?: string;
      readonly typed?: string;
      // The answer to the question after it, for a secret. With none, the input ends before it.
      readonly secret?: string;
      readonly atQuestion?: () => void;
      readonly atSecret?: () => void;
      // Kills the command as soon as it prints this.
      readonly killAt?: string;
    },
  ) => Promise<Answer>;
  // Switches between the real `cf` binary and the fast stand-in for the database group.
  readonly useRealCf: (real: boolean) => void;
  // Restores the working tree, git commit and recorded calls to the clean initial state.
  readonly reset: () => void;
  readonly remove: () => void;
}

// A database of our own next to the real ones, picked in package.json as they are.
const DATABASE = (folder: string) => `
import { appendFileSync, existsSync } from "node:fs";

const job = { id: "whole-id", ref: "shortref", name: "send_probe", step: "send_it", window: "new" };

// What each program of a command gives, one after the other.
const answers = process.argv.includes("run-job-again")
  ? [{ ...job, outcome: "failed", failedAt: 0, firstTriedAt: 0 }, { ...job, outcome: "started" }]
  : [{ sessions: 3, signIns: 1 }];

export const deployOf = () => ({
  missing: existsSync("${folder}/no-database")
    ? { what: "stand-in database", fix: "Create the stand-in database." }
    : undefined,
  secrets: ["STAND_IN_URL"],
  check: async () => ({ problems: [], notes: [], migrateTo: "0001_init.sql" }),
  migrate: async (values, print) => {
    appendFileSync("${folder}/calls", "migrate\\n");
    print?.("The stand-in migrates with " + values.STAND_IN_URL);
  },
  operator: ({ STAND_IN_URL }) =>
    STAND_IN_URL === ""
      ? { ok: false, problem: "STAND_IN_URL has no value." }
      : {
          ok: true,
          run: async () => {
            appendFileSync("${folder}/calls", "operate\\n");

            return answers.shift();
          },
        },
});
`;

const BINDING = `
import { bindings } from "cf/config";

export const databaseFor = () => ({ binding: bindings.text("stand-in"), worker: {} });
`;

const CF = (folder: string, group: string) => `#!/bin/bash
HERE="${folder}"
SECRETS="\${@: -1}"
env > "$HERE/env-$1"
cat "$HERE/env-$1" >> "$HERE/envs-cf"
case "$1 $2" in
  "workers deployments") if [ "$3" = list ]; then cat "$HERE/deployments"; exit 0; fi;;
  "workers versions") cat "$HERE/versions"; exit 0;;
esac
if [ "$1" = "${group}" ]; then
  case "$2" in create|migrations) echo "$*" >> "$HERE/calls";; esac
  if [ -f "$HERE/real-cf" ]; then
    "${REAL_CF}" "$@" > "$HERE/answer"
  else
    "${process.execPath}" "$HERE/fast-cf.mjs" "$@" > "$HERE/answer"
  fi
  STATUS=$?
  if [ -f "$HERE/on-$1" ]; then . "$HERE/on-$1"; fi
  cat "$HERE/answer"
  exit $STATUS
fi
echo "$*" >> "$HERE/calls"
if [ -f "$HERE/on-$1" ]; then . "$HERE/on-$1"; fi
`;

// First on the path of a command. The real one is behind it.
const GIT = (folder: string) => `#!/bin/bash
env >> "${folder}/envs-git"
PATH="\${PATH#*:}" exec git "$@"
`;

const VERIFY = (folder: string) => `
import { appendFileSync, existsSync } from "node:fs";

appendFileSync("${folder}/calls", "verify " + process.argv[2] + "\\n");
console.log("The stand-in check is ready.");
process.exitCode = existsSync("${folder}/not-ready") ? 1 : 0;
`;

// `account` is the environment of a fake Cloudflare.
// The real deploy commands, in a finished copy of the app with a commit. `cf`, the database and the last
// check are stand-ins, so nothing leaves the machine. With `database`, it is that real one, and the
// real `cf` runs the commands of this group, against the fake Cloudflare.
export const createProduct = (
  account: Readonly<Record<string, string>>,
  database = "standin",
  group = database,
): Product => {
  const folder = mkdtempSync(join(tmpdir(), "product-"));
  const app = join(folder, "app");
  const programs = join(app, "node_modules/.bin");

  const write = (path: string, text: string) => {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  };

  const edit = (path: string, change: (text: string) => string) => {
    write(path, change(readFileSync(join(app, path), "utf8")));
  };

  for (const part of PARTS) {
    cpSync(join(APP, part), join(app, part), { recursive: true });
  }

  mkdirSync(programs, { recursive: true });

  for (const name of readdirSync(join(APP, "node_modules"))) {
    if (!name.startsWith(".")) {
      symlinkSync(join(APP, "node_modules", name), join(app, "node_modules", name));
    }
  }

  writeFileSync(join(folder, "fast-cf.mjs"), FAST_CF_SCRIPT);
  writeFileSync(join(folder, "real-cf"), "");
  writeFileSync(join(programs, "cf"), CF(folder, group));
  chmodSync(join(programs, "cf"), 0o755);

  mkdirSync(join(folder, "path"));
  writeFileSync(join(folder, "path/git"), GIT(folder), { mode: 0o755 });

  for (const path of ["settings.ts", "cloudflare.config.ts"]) {
    edit(path, finished);
  }

  edit("package.json", (text) =>
    text.replace(/"\.\/database\/[a-z0-9]+\/\*\.ts"/u, `"./database/${database}/*.ts"`),
  );

  if (database === "standin") {
    write("database/standin/cloudflare/binding.ts", BINDING);
    write("database/standin/cloudflare/deploy.ts", DATABASE(folder));
    write(
      "database/standin/cloudflare/secrets.ts",
      'export const SECRETS = { shell: ["STAND_IN_URL"], typed: [] };\n',
    );
    // As its binding, which has no ID.
    write("database/standin/cloudflare/made.json", '{ "id": "" }\n');
    write("migrations/standin/0001_init.sql", "CREATE TABLE notes (id TEXT PRIMARY KEY);\n");
  }

  write("hosting/cloudflare/deploy-verify.ts", VERIFY(folder));
  write(".gitignore", "node_modules\n");

  const git = (...args: ReadonlyArray<string>): string =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...args],
      // A hook sets GIT_DIR, and that would point these commands at the real repo.
      { cwd: app, encoding: "utf8", env: { PATH: process.env["PATH"], HOME: folder } },
    ).trim();

  const live = (...ids: ReadonlyArray<string>) => {
    const versions = ids.map((id) => ({ version_id: id }));

    writeFileSync(join(folder, "deployments"), JSON.stringify({ deployments: [{ versions }] }));
    writeFileSync(join(folder, "versions"), JSON.stringify(ids.map((id) => ({ id }))));
  };

  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git("commit", "--quiet", "--message", "x");
  const baseCommit = git("rev-parse", "HEAD");
  const keep = new Set(["app", "path", "fast-cf.mjs", "real-cf"]);

  live("v1");

  const useRealCf = (real: boolean) =>
    real
      ? writeFileSync(join(folder, "real-cf"), "")
      : rmSync(join(folder, "real-cf"), { force: true });

  const reset = () => {
    for (const entry of readdirSync(folder).filter((name) => !keep.has(name))) {
      rmSync(join(folder, entry), { recursive: true, force: true });
    }

    live("v1");

    const dirty = git("status", "--porcelain") !== "";

    if (dirty || git("rev-parse", "HEAD") !== baseCommit) {
      git("reset", "--quiet", "--hard", baseCommit);
    }

    if (dirty) {
      git("clean", "--quiet", "-fd");
    }
  };

  return {
    app,
    worker: finished(worker.name),
    git,
    write,
    live,
    useRealCf,
    reset,
    onCf: (command, script) => writeFileSync(join(folder, `on-${command}`), script),
    setVersions: (json) => writeFileSync(join(folder, "versions"), json),
    notReady: () => writeFileSync(join(folder, "not-ready"), ""),
    withoutDatabase: () => writeFileSync(join(folder, "no-database"), ""),
    calls: () =>
      existsSync(join(folder, "calls"))
        ? readFileSync(join(folder, "calls"), "utf8").trimEnd().split("\n")
        : [],
    envOf: (command) => readFileSync(join(folder, `env-${command}`), "utf8"),
    envsOf: (program) => readFileSync(join(folder, `envs-${program}`), "utf8"),
    run: (
      script,
      { args = [], env = {}, first = "", typed, secret, atQuestion, atSecret, killAt } = {},
    ) =>
      new Promise((resolve) => {
        const command = spawn(process.execPath, [`hosting/cloudflare/${script}.ts`, ...args], {
          cwd: app,
          env: {
            PATH: `${join(folder, "path")}${delimiter}${process.env["PATH"] ?? ""}`,
            HOME: folder,
            ...account,
            ...SECRETS,
            ...env,
          },
        });

        let output = "";
        const apart = { stdout: "", stderr: "" };

        // Each question that this answers, in order.
        const questions = [
          { at: "Type yes", answer: typed, before: atQuestion },
          { at: "does not show: ", answer: secret, before: atSecret },
        ].filter(({ answer }) => answer !== undefined);

        const read = (from: "stdout" | "stderr") => (chunk: Buffer) => {
          output += chunk.toString();
          apart[from] += chunk.toString();

          if (killAt !== undefined && output.includes(killAt)) {
            command.kill("SIGKILL");
          }

          const [question] = questions;

          if (question !== undefined && output.includes(question.at)) {
            questions.shift();
            question.before?.();
            command.stdin.write(`${question.answer}\n`);

            if (questions.length === 0) {
              command.stdin.end();
            }
          }
        };

        command.stdin.write(first);
        command.stdout.on("data", read("stdout"));
        command.stderr.on("data", read("stderr"));

        if (typed === undefined) {
          command.stdin.end();
        }

        command.on("close", (status) => {
          resolve({ status, output, ...apart });
        });
      }),
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
};
