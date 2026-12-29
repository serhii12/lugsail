import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export const REPO = "harbor-owner/harbor-app";

export const GH_LOGIN = { GH_TOKEN: "planted-gh-token", GITHUB_TOKEN: "planted-github-token" };

export const NOT_FOR_GH = {
  GH_DEBUG: "api",
  DEBUG: "1",
  GH_HOST: "git.example",
  GH_REPO: "other-owner/other-app",
};

const GH = (folder: string, log: string) => `#!/bin/bash
HERE="${folder}"
CALL="$HERE/call-$(ls "$HERE" | grep -c -- '-args$')"
printf '%s\\n' "$@" > "$CALL-args"
env > "$CALL-env"
cat > "$CALL-stdin"
echo gh $1 $2 >> "${log}"
if [ -f "$HERE/on-$1" ]; then . "$HERE/on-$1"; fi
# With no repo named, the real one takes upstream before origin.
if [ "$3" = "--json" ]; then REPO="upstream-owner/harbor-app"; else REPO="\${3#*github.com?}"; fi
REPO="\${REPO%.git}"
case "$1 $2" in
  "--version ") echo "gh version 2.25.0 (2023-03-21)";;
  "repo view") echo "{\\"nameWithOwner\\":\\"$REPO\\",\\"isPrivate\\":true,\\"url\\":\\"https://github.com/$REPO\\"}";;
esac
`;

const GIT = (folder: string) => `#!/bin/bash
env > "${folder}/git-env"
PATH="\${PATH#*:}" exec git "$@"
`;

interface GhCall {
  readonly args: ReadonlyArray<string>;
  readonly env: string;
  readonly stdin: string;
}

export interface Gh {
  readonly env: Readonly<Record<string, string>>;
  readonly on: (command: string, script: string) => void;
  readonly calls: () => ReadonlyArray<GhCall>;
  readonly log: () => ReadonlyArray<string>;
  readonly note: (line: string) => void;
  readonly leaks: (shown: string, secrets: ReadonlyArray<string>) => ReadonlyArray<string>;
  readonly reset: () => void;
  readonly remove: () => void;
}

export const createGh = (): Gh => {
  const folder = mkdtempSync(join(tmpdir(), "gh-"));
  const notes = mkdtempSync(join(tmpdir(), "gh-log-"));
  const log = join(notes, "log");

  writeFileSync(join(folder, "gh"), GH(folder, log), { mode: 0o755 });
  writeFileSync(join(folder, "git"), GIT(folder), { mode: 0o755 });

  const calls = () =>
    readdirSync(folder)
      .filter((name) => name.endsWith("-args"))
      .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .map((name) => {
        const read = (part: string) =>
          readFileSync(join(folder, name.replace(/args$/u, part)), "utf8");

        return {
          args: read("args").trimEnd().split("\n"),
          env: read("env"),
          stdin: read("stdin"),
        };
      });

  return {
    env: {
      PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`,
      ...NOT_FOR_GH,
      ...GH_LOGIN,
    },
    on: (command, script) => writeFileSync(join(folder, `on-${command}`), script),
    calls,
    log: () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []),
    note: (line) => appendFileSync(log, `${line}\n`),
    leaks: (output, secrets) => {
      const gitEnv = join(folder, "git-env");
      const git = existsSync(gitEnv) ? readFileSync(gitEnv, "utf8") : "";
      const shown = [output, git, ...calls().flatMap(({ args }) => args)].join("\n");
      const toGh = calls().map(({ env }) => env);
      const login = Object.values(GH_LOGIN);

      const wrong = toGh.filter(
        (env) =>
          /^(?:GH_DEBUG|DEBUG|GH_HOST|GH_REPO|CLOUDFLARE_\w+)=/mu.test(env) ||
          !login.every((secret) => env.includes(secret)),
      );

      return [
        ...secrets.filter((secret) => [shown, ...toGh].join("\n").includes(secret)),
        ...login.filter((secret) => shown.includes(secret)),
        ...wrong.map(() => "a start of gh with a wrong environment"),
      ];
    },
    remove: () => {
      rmSync(folder, { recursive: true, force: true });
      rmSync(notes, { recursive: true, force: true });
    },
    reset: () => {
      for (const entry of readdirSync(folder)) {
        if (entry !== "gh" && entry !== "git") {
          rmSync(join(folder, entry), { recursive: true, force: true });
        }
      }

      rmSync(log, { force: true });
    },
  };
};
