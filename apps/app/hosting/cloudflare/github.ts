import { execFile } from "node:child_process";

import { Option, Schema } from "effect";

import { APP_DIR, childEnv } from "./cf.ts";
import { Stop } from "./stop.ts";

// The environment that the deploy job runs in.
export const ENVIRONMENT = "production";

// The first version that can set a variable of an environment.
const OLDEST = { major: 2, minor: 25 };

export interface Repo {
  // Owner and name.
  readonly name: string;
  readonly isPrivate: boolean;
}

interface Answer {
  readonly ok: boolean;
  readonly isMissing: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

// A login that the shell holds, as on a machine with no keyring. Only `gh` gets it, and no text may show it.
export const GH_SECRETS = ["GH_TOKEN", "GITHUB_TOKEN"];

// Where `gh` finds the login of the person. No GH_DEBUG, and nothing that points it at another repo or host.
const LOGIN = [...GH_SECRETS, "GH_CONFIG_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"];

// Starts `gh` itself, with no shell. What goes in on stdin is in no argument and in no environment.
export const runGh = (args: ReadonlyArray<string>, input = ""): Promise<Answer> =>
  new Promise((resolve) => {
    const running = execFile(
      "gh",
      args,
      {
        cwd: APP_DIR,
        env: childEnv(Object.fromEntries(LOGIN.map((name) => [name, process.env[name]]))),
        timeout: 60_000,
      },
      (error, stdout, stderr) => {
        resolve({ ok: error === null, isMissing: error?.code === "ENOENT", stdout, stderr });
      },
    );

    // It can end before it reads. Its exit code says so.
    running.stdin?.on("error", () => {});
    running.stdin?.end(input);
  });

const isNewEnough = (version: string): boolean => {
  const [, major, minor] = /^gh version (\d+)\.(\d+)\./u.exec(version) ?? [];

  return (
    Number(major) > OLDEST.major ||
    (Number(major) === OLDEST.major && Number(minor) >= OLDEST.minor)
  );
};

const decodeRepo = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      nameWithOwner: Schema.String,
      isPrivate: Schema.Boolean,
      url: Schema.String,
    }),
  ),
);

// A login inside the address is for Git alone, and no argument of `gh` may hold it.
const withoutLogin = (address: string): string => {
  if (!/^https?:/iu.test(address) || !URL.canParse(address)) {
    return address;
  }

  const url = new URL(address);

  url.username = "";
  url.password = "";

  return url.href;
};

// Undefined when Git says no.
const askGit = (args: ReadonlyArray<string>): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile("git", args, { cwd: APP_DIR, env: childEnv({}) }, (error, stdout) => {
      resolve(error === null ? stdout.trim() : undefined);
    });
  });

// By itself, `gh` takes the remote `upstream` before `origin`. In a fork, that is the repo of somebody else.
const originUrl = async (): Promise<string> => {
  const address = await askGit(["remote", "get-url", "origin"]);

  if (address === undefined) {
    throw new Stop("This folder has no Git remote origin. Push the project to GitHub first.");
  }

  return withoutLogin(address);
};

// The top folder of the project, where `.github` is.
export const projectRoot = async (): Promise<string> => {
  const root = await askGit(["rev-parse", "--show-toplevel"]);

  if (root === undefined) {
    throw new Stop("This folder is in no Git repo.");
  }

  return root;
};

// The repo that `origin` points at, once `gh` can write to it.
export const findRepo = async (): Promise<Repo> => {
  const version = await runGh(["--version"]);

  if (version.isMissing) {
    throw new Stop("gh is not installed. Get it from https://cli.github.com.");
  }

  if (!isNewEnough(version.stdout)) {
    throw new Stop(`gh is too old. It must be ${OLDEST.major}.${OLDEST.minor}.0 or later.`);
  }

  if (!(await runGh(["auth", "status", "--hostname", "github.com"])).ok) {
    throw new Stop("gh is not logged in to github.com. Run: gh auth login.");
  }

  const found = await runGh([
    "repo",
    "view",
    await originUrl(),
    "--json",
    "nameWithOwner,isPrivate,url",
  ]);

  const repo = Option.getOrUndefined(decodeRepo(found.stdout));

  if (!found.ok || repo === undefined) {
    throw new Stop(
      "gh finds no GitHub repo at the Git remote origin. Push the project to GitHub first. An origin with an SSH host alias does not count: give it the github.com address.",
    );
  }

  if (repo.url !== `https://github.com/${repo.nameWithOwner}`) {
    throw new Stop(`The repo ${repo.nameWithOwner} is not on github.com.`);
  }

  return { name: repo.nameWithOwner, isPrivate: repo.isPrivate };
};
