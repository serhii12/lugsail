import { Schema } from "effect";

import cloudflareConfig from "../../cloudflare.config.ts";
import { startCloudflareApi } from "./cloudflare-api.ts";
import { createGh, type Gh, GH_LOGIN, REPO } from "./cloudflare-gh.ts";
import { createProduct, finished, type Product, SECRETS } from "./cloudflare-product.ts";

export const NAME = `GitHub deploys of ${REPO}`;

// Its signs look different in JSON and in a URL.
export const MADE = { id: "new-id", value: 'marker"of/the+new token' };

// Every form of it that a text can have.
const FORMS = [MADE.value, encodeURIComponent(MADE.value), JSON.stringify(MADE.value).slice(1, -1)];

// The checks of `gh`, in order.
export const CHECKED = ["gh --version", "gh auth status", "gh repo view", "gh api --hostname"];

export const DONE = [...CHECKED, "gh variable set", "create", "verify", "gh secret set", "verify"];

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

type Step = "create" | "verify" | "verify again" | "delete" | "groups" | "list" | "zones";

type Options = NonNullable<Parameters<Product["run"]>[1]>;

export interface TokenRun {
  readonly product: Product;
  // Runs the command. Throws when a secret is in what it shows, or goes to a program or a call that it is not for.
  readonly start: (options?: Options) => ReturnType<Product["run"]>;
  readonly account: string;
  // What the stand-in does for this command, in Bash, before its own answer.
  readonly onGh: Gh["on"];
  readonly ghCalls: Gh["calls"];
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
  // Resets the fake account, product, git remotes and gh state for the next test.
  readonly reset: () => void;
  readonly stop: () => Promise<void>;
}

const PAGES = 6;

const PAGE = 50;

const decodeBody = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

// The real command, with a Cloudflare account and a `gh` that keep what they get.
export const startTokenRun = async (database: string): Promise<TokenRun> => {
  const api = await startCloudflareApi();
  const product = createProduct(api.env, database);
  const gh = createGh();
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

  const resetRemotes = () => {
    const remotes = product
      .git("remote")
      .split("\n")
      .filter((name) => name !== "");

    for (const remote of remotes) {
      product.git("remote", "remove", remote);
    }

    product.git("remote", "add", "origin", `https://github.com/${REPO}.git`);
  };

  const serve: typeof api.serve = (path, answer) => {
    api.serve(path, (asked) => {
      heard.push(JSON.stringify(asked));

      return answer(asked);
    });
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
      gh.note(`${method === "DELETE" ? "delete" : method} ${id}`);

      return answers.deleted === undefined
        ? orFailure("delete", () => ({ id }))
        : { status: 200, raw: answers.deleted };
    });
  };

  const addZone = (name: string, id = `id-${name}`) => {
    api.answer(`/zones?name=${name}&account.id=${account}`, [
      { id, name, account: { id: account, name: "Harbor" } },
    ]);
  };

  const setupRoutes = () => {
    serve("/tokens/permission_groups", async () => orFailure("groups", () => [...groups]));

    for (let page = 1; page <= PAGES; page += 1) {
      serve(`/tokens?page=${page}&per_page=${PAGE}`, async () => {
        tokens.forEach(({ id }) => serveDelete(id));

        return orFailure("list", () => tokens.slice((page - 1) * PAGE, page * PAGE));
      });
    }

    serve("/tokens", async ({ body }) => {
      gh.note("create");
      created.push(decodeBody(body));

      return orFailure("create", () => answers.made);
    });

    serve("/tokens/verify", async ({ authorization }) => {
      const isAgain = gh.log().includes("gh secret set");

      gh.note("verify");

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
    addZone(ZONE.name, ZONE.id);
  };

  const reset = () => {
    api.reset();
    product.reset();
    gh.reset();
    resetRemotes();
    failures.clear();
    groups.splice(0, groups.length, ...GROUPS);
    tokens.length = 0;
    created.length = 0;
    heard.length = 0;
    answers.made = { ...MADE, status: "active" };
    answers.verified = { id: MADE.id, status: "active" };
    answers.verifiedAgain = { id: MADE.id, status: "active" };
    answers.deleted = undefined;
    setupRoutes();
  };

  reset();

  const start = async (options: Options = { args: ["--yes"] }) => {
    const answer = await product.run("deploy-token", {
      ...options,
      env: { ...gh.env, ...options.env },
    });

    const toCloudflare = [...heard, ...api.asked()].join("\n");

    const leaked = [
      ...gh.leaks(answer.output, [...FORMS, ...Object.values(SECRETS)]),
      ...Object.values(GH_LOGIN).filter((secret) => toCloudflare.includes(secret)),
    ];

    if (leaked.length > 0) {
      throw new Error(`Leaked: ${leaked.join(", ")}.`);
    }

    return answer;
  };

  return {
    product,
    start,
    account,
    onGh: gh.on,
    ghCalls: gh.calls,
    groups,
    tokens,
    created,
    log: gh.log,
    fail: (step, status) => {
      if (step === "zones") {
        api.fail(`&account.id=${account}`, status);
      }

      failures.set(step, status);
    },
    answers,
    addZone,
    reset,
    stop: async () => {
      await api.stop();
      product.remove();
      gh.remove();
    },
  };
};
