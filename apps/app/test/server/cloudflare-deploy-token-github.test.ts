import { beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { GH_LOGIN, NOT_FOR_GH, REPO } from "../support/cloudflare-gh.ts";
import { CHECKED, DATABASES, startTokenRun, type TokenRun } from "../support/cloudflare-token.ts";

// Each one starts a real program. What the command asks `gh`, and what it gives to it.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let run: TokenRun;

beforeAll(async () => {
  run = await startTokenRun(DATABASES[0]?.database ?? "");

  return () => run.stop();
});

beforeEach(() => run.reset());

const linesOf = (values: Readonly<Record<string, string>>): Array<string> =>
  Object.entries(values).map(([name, value]) => `${name}=${value}`);

// The number is how many checks of `gh` ran.
it.each([
  ["--version", 'echo "gh version 2.24.3 (2023-03-09)"; exit 0', "gh is too old.", 1],
  ["--version", 'echo "gh version 1.99.0 (2021-01-01)"; exit 0', "gh is too old.", 1],
  ["auth", "exit 1", "gh is not logged in to github.com.", 2],
  ["repo", "exit 1", "gh finds no GitHub repo", 3],
  ["repo", "echo '{}'; exit 0", "gh finds no GitHub repo", 3],
  [
    "repo",
    `echo '{"nameWithOwner":"a/b","isPrivate":true,"url":"https://git.example/a/b"}'; exit 0`,
    "is not on github.com",
    3,
  ],
  ["api", 'echo "gh: Not Found (HTTP 404)" >&2; exit 1', "has no environment production", 4],
  ["api", 'echo "gh: Forbidden (HTTP 403)" >&2; exit 1', "GitHub Free has no environments", 4],
  ["api", 'echo "error connecting" >&2; exit 1', "GitHub did not say", 4],
])("makes nothing when gh %s runs: %s", async (command, script, sentence, checks) => {
  run.onGh(command, script);

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain(sentence);
  expect(run.log()).toEqual(CHECKED.slice(0, checks));
});

it("makes nothing without a remote origin", async () => {
  run.product.git("remote", "rename", "origin", "upstream");

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain("no Git remote origin");
  expect(run.log()).toEqual(CHECKED.slice(0, 2));
});

it.each([
  "https://github.com/fork-owner/harbor-app.git",
  "git@github.com:fork-owner/harbor-app.git",
])("takes the repo of origin and not of upstream, at %s", async (url) => {
  run.product.git("remote", "set-url", "origin", url);
  run.product.git("remote", "add", "upstream", `https://github.com/${REPO}.git`);

  expect((await run.start()).status).toBe(0);
  expect(
    run.ghCalls().flatMap(({ args }) => (args[1] === "set" ? [args.slice(-2).join(" ")] : [])),
  ).toEqual(["--repo github.com/fork-owner/harbor-app", "--repo github.com/fork-owner/harbor-app"]);
});

it.each(["https", "HTTPS"])(
  "keeps a login inside the %s address of origin out of the arguments of gh",
  async (scheme) => {
    run.product.git(
      "remote",
      "set-url",
      "origin",
      `${scheme}://someone:planted-remote-login@github.com/${REPO}.git`,
    );

    expect((await run.start()).status).toBe(0);

    const args = run.ghCalls().flatMap((call) => call.args);

    expect(args).toContain(`https://github.com/${REPO}.git`);
    expect(args.filter((arg) => arg.includes("planted-remote-login"))).toEqual([]);
  },
);

it("gives gh the login of the shell, and no name that changes what it does", async () => {
  await run.start();

  const envs = run.ghCalls().map(({ env }) => env.split("\n"));

  expect(envs).not.toEqual([]);

  for (const env of envs) {
    expect(env).toEqual(expect.arrayContaining(linesOf(GH_LOGIN)));
    expect(linesOf(NOT_FOR_GH).filter((line) => env.includes(line))).toEqual([]);
  }
});
