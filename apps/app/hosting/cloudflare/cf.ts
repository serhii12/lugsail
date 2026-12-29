import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { promisify } from "node:util";

import type { Values } from "../deploy.ts";

export const APP_DIR = join(import.meta.dirname, "../..");

export const CF = join(APP_DIR, "node_modules/.bin/cf");

const ACCOUNT = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];

const SHELL = [
  "PATH",
  "HOME",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "CI",
  "LANG",
  "TERM",
  "NO_COLOR",
  "DO_NOT_TRACK",
  "CF_SEND_TELEMETRY",
  "NODE_EXTRA_CA_CERTS",
  ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].flatMap((name) => [name, name.toLowerCase()]),
];

const pick = (names: ReadonlyArray<string>, from: Values): Values =>
  Object.fromEntries(
    names.flatMap((name) => (from[name] === undefined ? [] : [[name, from[name]]])),
  );

// Nothing else of the shell goes along.
export const childEnv = (values: Values): NodeJS.ProcessEnv => ({
  ...pick(SHELL, process.env),
  ...values,
});

export const valuesFrom = (env: Values, names: ReadonlyArray<string>): Values =>
  pick([...ACCOUNT, "CLOUDFLARE_API_BASE_URL", ...names], env);

// `cf` gets the account, and never another secret that a release holds.
const cfEnv = (values: Values): NodeJS.ProcessEnv => childEnv(valuesFrom(values, []));

export const isPipeline = (env: Values): boolean =>
  env["GITHUB_ACTIONS"] === "true" || !["", "0", "false"].includes(env["CI"] ?? "");

// Empty in GitHub for a secret that nobody set.
export const canAsk = (values: Values): boolean =>
  ACCOUNT.every((name) => (values[name] ?? "") !== "");

export const askCf = async (
  values: Values,
  args: ReadonlyArray<string>,
  cf = CF,
  cwd?: string,
): Promise<string> => {
  const { stdout } = await promisify(execFile)(cf, args, {
    cwd,
    env: cfEnv(values),
    timeout: 30_000,
    maxBuffer: 16 * 1_024 * 1_024,
  });

  return stdout;
};

// Takes one line for a person and hides the secrets, so a program never writes to the terminal
// itself.
export type Print = (line: string) => void;

const printLines = async (from: Readable, print: Print): Promise<void> => {
  for await (const line of createInterface({ input: from })) {
    print(line);
  }
};

// Nobody can answer it, so `cf` takes the answer that it takes in a pipeline.
export const runCf = async (
  values: Values,
  args: ReadonlyArray<string>,
  print: Print,
  cf = CF,
): Promise<boolean> => {
  const running = spawn(cf, args, {
    cwd: APP_DIR,
    env: cfEnv(values),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const [[status]] = await Promise.all([
    once(running, "close"),
    printLines(running.stdout, print),
    printLines(running.stderr, print),
  ]);

  return status === 0;
};
