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

import { Schema } from "effect";

import cloudflareConfig from "../../cloudflare.config.ts";
import { startCloudflareApi } from "./cloudflare-api.ts";
import { createProduct, finished, type Product, SECRETS } from "./cloudflare-product.ts";

export const REPO = "harbor-owner/harbor-app";
export const NAME = `GitHub deploys of ${REPO}`;

// Its signs look different in JSON and in a URL.
export const MADE = { id: "new-id", value: 'marker"of/the+new token' };

// Every form of it that a text can have.
const FORMS = [MADE.value, encodeURIComponent(MADE.value), JSON.stringify(MADE.value).slice(1, -1)];

// The checks of `gh`, in order.
export const CHECKED = ["gh --version", "gh auth status", "gh repo view", "gh api --hostname"];

export const DONE = [...CHECKED, "gh variable set", "create", "verify", "gh secret set", "verify"];

// The login that the shell holds for `gh`.
export const GH_LOGIN = { GH_TOKEN: "planted-gh-token", GITHUB_TOKEN: "planted-github-token" };

// What `gh` must not get.
export const NOT_FOR_GH = {
  GH_DEBUG: "api",
  DEBUG: "1",
  GH_HOST: "git.example",
  GH_REPO: "other-owner/other-app",
};

export const DATABASES = [
  // The folder of the database, its right, and the ID of that right.
  // only: d1
  { database: "d1", right: "D1 Write", group: "id-d1" },
  // end
  // only: postgres
  { database: "postgres", right: "Hyperdrive Read", group: "id-hyperdrive" },
  // end
];

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

export const ZONE = {
  id: "zone-id",
  name: finished(worker.domains[0] ?? "")
    .split(".")
    .slice(-2)
    .join("."),
};

const ACCOUNT_SCOPE = "com.cloudflare.api.account";
const ZONE_SCOPE = "com.cloudflare.api.account.zone";

type Token = {
  readonly id: string;
  readonly name: string;
};

type Group = Token & {
  readonly scopes: ReadonlyArray<string>;
  readonly is_selectable: boolean;
};

const group = (id: string, name: string, scope = ACCOUNT_SCOPE): Group => ({
  id,
  name,
  scopes: [scope],
  is_selectable: true,
});

const GROUPS = [
  group("id-scripts", "Workers Scripts Write"),
  group("id-scripts-read", "Workers Scripts Read"),
  group("id-routes", "Workers Routes Write", ZONE_SCOPE),
  // The same name for something else.
  group("id-routes-other", "Workers Routes Write", "com.cloudflare.api.user"),
  // only: d1
  group("id-d1", "D1 Write"),
  // end
  // only: postgres
  group("id-hyperdrive", "Hyperdrive Read"),
  // end
];

// Records each start, and answers as the real one does. A script in $HERE/on-<command> comes first.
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

// Keeps its environment. The real one is behind it on the path.
const GIT = (folder: string) => `#!/bin/bash
env > "${folder}/git-env"
PATH="\${PATH#*:}" exec git "$@"
`;

interface GhCall {
  readonly args: ReadonlyArray<string>;
  readonly env: string;
  readonly stdin: string;
}

type Step = "create" | "verify" | "verify again" | "delete" | "groups" | "list" | "zones";

type Options = NonNullable<Parameters<Product["run"]>[1]>;

export interface TokenRun {
  readonly product: Product;
  // Runs the command. Throws when a secret is in what it shows, or goes to a program or a call that it is not for.
  readonly start: (options?: Options) => ReturnType<Product["run"]>;
  readonly account: string;
  // What the stand-in does for this command, in Bash, before its own answer.
  readonly onGh: (command: string, script: string) => void;
  readonly ghCalls: () => ReadonlyArray<GhCall>;
  readonly groups: Group[];
  // The tokens of the account.
  readonly tokens: Token[];
  // The bodies of the calls that make a token.
  readonly created: Schema.Json[];
  // What changed something or asked `gh`, in order: `gh secret set`, `create`, `verify`, `delete <id>`.
  readonly log: () => ReadonlyArray<string>;
  // From now on this step gets that HTTP status.
  readonly fail: (step: Step, status: number) => void;
  // What Cloudflare gives for a new token, and for the question whether it works.
  // `verifiedAgain` is for the look after GitHub has it. `deleted` is the whole body, with HTTP 200.
  readonly answers: {
    made: Schema.Json;
    verified: Schema.Json;
    verifiedAgain: Schema.Json;
    deleted: string | undefined;
  };
  // Another zone of the account.
  readonly addZone: (name: string) => void;
  readonly stop: () => Promise<void>;
}

const PAGES = 6;

const PAGE = 50;

const decodeBody = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

// The real command, with a Cloudflare account and a `gh` that keep what they get.
export const startTokenRun = async (database: string): Promise<TokenRun> => {
  const api = await startCloudflareApi();
  const product = createProduct(api.env, database);
  const folder = mkdtempSync(join(tmpdir(), "gh-"));
  const notes = mkdtempSync(join(tmpdir(), "gh-log-"));
  const log = join(notes, "log");
  const account = api.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
  const failures = new Map<Step, number>();
  const groups = [...GROUPS];
  const tokens: Token[] = [];
  const created: Schema.Json[] = [];

  const heard: string[] = [];

  const answers: TokenRun["answers"] = {
    made: { ...MADE, status: "active" },
    verified: { id: MADE.id, status: "active" },
    verifiedAgain: { id: MADE.id, status: "active" },
    deleted: undefined,
  };

  product.git("remote", "add", "origin", `https://github.com/${REPO}.git`);

  writeFileSync(join(folder, "gh"), GH(folder, log), { mode: 0o755 });

  writeFileSync(join(folder, "git"), GIT(folder), { mode: 0o755 });

  const readLog = () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []);

  const serve: typeof api.serve = (path, answer) => {
    api.serve(path, (asked) => {
      heard.push(JSON.stringify(asked));

      return answer(asked);
    });
  };

  const note = (line: string) => {
    appendFileSync(log, `${line}\n`);
  };

  const orFailure = (step: Step, result: () => Schema.Json) => {
    const status = failures.get(step);

    // Cloudflare can say anything in an error, so this one says the token that it was asked with.
    return status === undefined
      ? { status: 200, result: result() }
      : {
          status,
          message: `refused ${step.startsWith("verify") ? MADE.value : SECRETS.CLOUDFLARE_API_TOKEN}`,
        };
  };

  const serveDelete = (id: string) => {
    serve(`/tokens/${id}`, async ({ method }) => {
      note(`${method === "DELETE" ? "delete" : method} ${id}`);

      return answers.deleted === undefined
        ? orFailure("delete", () => ({ id }))
        : { status: 200, raw: answers.deleted };
    });
  };

  serve("/tokens/permission_groups", async () => orFailure("groups", () => [...groups]));

  for (let page = 1; page <= PAGES; page += 1) {
    serve(`/tokens?page=${page}&per_page=${PAGE}`, async () => {
      tokens.forEach(({ id }) => serveDelete(id));

      return orFailure("list", () => tokens.slice((page - 1) * PAGE, page * PAGE));
    });
  }

  serve("/tokens", async ({ body }) => {
    note("create");
    created.push(decodeBody(body));

    return orFailure("create", () => answers.made);
  });

  serve("/tokens/verify", async ({ authorization }) => {
    const isAgain = readLog().includes("gh secret set");

    note("verify");

    if (authorization !== `Bearer ${MADE.value}`) {
      return { status: 401 };
    }

    return isAgain
      ? orFailure("verify again", () => answers.verifiedAgain)
      : orFailure("verify", () => answers.verified);
  });

  serveDelete(MADE.id);

  // An account answers with an empty list for a zone that it does not have.
  api.answer(`&account.id=${account}`, []);

  const addZone = (name: string, id = `id-${name}`) => {
    api.answer(`/zones?name=${name}&account.id=${account}`, [
      { id, name, account: { id: account, name: "Harbor" } },
    ]);
  };

  addZone(ZONE.name, ZONE.id);

  const ghCalls = () =>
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

  const start = async (options: Options = { args: ["--yes"] }) => {
    const answer = await product.run("deploy-token", {
      ...options,
      env: {
        // The stand-in for `gh` first.
        PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`,
        ...NOT_FOR_GH,
        ...GH_LOGIN,
        ...options.env,
      },
    });

    const calls = ghCalls();
    const gitEnv = join(folder, "git-env");
    const git = existsSync(gitEnv) ? readFileSync(gitEnv, "utf8") : "";

    const shown = [answer.output, git, ...calls.flatMap(({ args }) => args)].join("\n");
    const toGh = calls.map(({ env }) => env).join("\n");
    const toCloudflare = [...heard, ...api.asked()].join("\n");
    const login = Object.values(GH_LOGIN);

    const leaked = [
      ...[...FORMS, ...Object.values(SECRETS)].filter((secret) =>
        `${shown}\n${toGh}`.includes(secret),
      ),
      ...login.filter((secret) => `${shown}\n${toCloudflare}`.includes(secret)),
    ];

    const wrong = calls.filter(
      ({ env }) =>
        /^(?:GH_DEBUG|DEBUG|GH_HOST|GH_REPO|CLOUDFLARE_\w+)=/mu.test(env) ||
        !login.every((secret) => env.includes(secret)),
    );

    if (leaked.length > 0 || wrong.length > 0) {
      throw new Error(
        `Leaked: ${leaked.join(", ")}. Starts of gh with a wrong environment: ${wrong.length}.`,
      );
    }

    return answer;
  };

  return {
    product,
    start,
    account,
    onGh: (command, script) => writeFileSync(join(folder, `on-${command}`), script),
    ghCalls,
    groups,
    tokens,
    created,
    log: readLog,
    fail: (step, status) => {
      if (step === "zones") {
        api.fail(`&account.id=${account}`, status);
      }

      failures.set(step, status);
    },
    answers,
    addZone,
    stop: async () => {
      await api.stop();
      product.remove();
      rmSync(folder, { recursive: true, force: true });
      rmSync(notes, { recursive: true, force: true });
    },
  };
};
