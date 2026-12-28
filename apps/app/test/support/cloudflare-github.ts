import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { Schema } from "effect";

import { createGh, type Gh, REPO } from "./cloudflare-gh.ts";
import {
  type Answer,
  answersOf,
  decodeFields,
  type Held,
  MISSING,
  newRepo,
  RULESET_FILE,
  WANTED_TEXT,
} from "./cloudflare-github-state.ts";
import { createProduct, type Product, SECRETS } from "./cloudflare-product.ts";

// What the real `gh api` does with its flags, its input and an error. $CALL is where the stand-in for `gh`
// keeps what it got.
const FORWARD = `
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const [base, call] = process.argv.slice(2);
const { values, positionals } = parseArgs({
  args: readFileSync(call + "-args", "utf8").trimEnd().split("\\n"),
  allowPositionals: true,
  options: {
    hostname: { type: "string" },
    method: { type: "string" },
    header: { type: "string", multiple: true },
    input: { type: "string" },
  },
});

const response = await fetch(base + "/" + positionals[1], {
  method: values.method,
  headers: { ...Object.fromEntries(values.header.map((line) => line.split(": "))), "x-hostname": values.hostname },
  ...(values.input === "-" ? { body: readFileSync(call + "-stdin") } : {}),
});
const body = await response.text();

process.stdout.write(body);

if (!response.ok) {
  const status = "HTTP " + response.status;

  console.error("gh: " + (body === "" ? status : JSON.parse(body).message + " (" + status + ")"));
  process.exitCode = 1;
}
`;

interface Asked {
  // Such as `PUT /environments/production`, after the path of the repo.
  readonly request: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}

interface Refusal {
  readonly status: number;
  readonly message: string;
  readonly errors?: ReadonlyArray<Schema.Json>;
  // What changes at GitHub at that moment.
  readonly first?: () => void;
}

export interface GithubRun {
  readonly product: Product;
  readonly gh: Gh;
  readonly held: Held;
  // Runs the command. Throws when a secret is in what it shows, or when `gh` gets a wrong environment.
  readonly start: (options?: Parameters<Product["run"]>[1]) => ReturnType<Product["run"]>;
  readonly asked: () => ReadonlyArray<Asked>;
  // Each write that GitHub got, in order, also a refused one.
  readonly writes: () => ReadonlyArray<string>;
  readonly refuse: (request: string, refusal: Refusal) => void;
  // From now on GitHub says yes to this one and does nothing.
  readonly forget: (request: string) => void;
  readonly stop: () => Promise<void>;
}

// The real command, with a `gh` in front of a GitHub that keeps what it gets. The repo is new: nothing is set.
export const startGithubRun = async (): Promise<GithubRun> => {
  const product = createProduct({});
  const gh = createGh();
  const asked: Asked[] = [];
  const refusals = new Map<string, Refusal>();
  const forgotten = new Set<string>();

  const held = newRepo();
  const answers = answersOf(held);

  const answerTo = (method: string, url: URL, body: string): Answer => {
    const path = url.pathname.replace(`/repos/${REPO}`, "");
    const request = `${method} ${path}`;
    const refusal = refusals.get(request);

    if (refusal !== undefined) {
      refusal.first?.();

      return {
        status: refusal.status,
        body: { message: refusal.message, errors: refusal.errors ?? [] },
      };
    }

    if (forgotten.has(request)) {
      return { status: 200, body: {} };
    }

    const id = Number(/\/(\d+)$/u.exec(path)?.[1] ?? 0);
    const answer = answers.get(request.replace(/\/\d+$/u, "/:id"));

    return answer?.(body === "" ? {} : decodeFields(body), url.searchParams, id) ?? MISSING;
  };

  const server = createServer();

  const serve = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "", "http://github.invalid");
    const method = request.method ?? "";
    const body = await text(request);

    asked.push({
      request: `${method} ${url.pathname.replace(`/repos/${REPO}`, "")}`,
      headers: {
        host: String(request.headers["x-hostname"]),
        accept: request.headers.accept,
        type: request.headers["content-type"],
        version: String(request.headers["x-github-api-version"]),
      },
      body,
    });

    const answer = answerTo(method, url, body);

    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
  };

  server.on("request", (request, response) => {
    void serve(request, response);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(server.address());

  product.write(RULESET_FILE, WANTED_TEXT);
  product.write("forward.mjs", FORWARD);
  product.git("remote", "add", "origin", `https://github.com/${REPO}.git`);

  gh.on(
    "api",
    `"${process.execPath}" "${join(product.app, "forward.mjs")}" "http://127.0.0.1:${port}" "$CALL"; exit $?`,
  );

  return {
    product,
    gh,
    held,
    start: async (options = { args: ["--yes"] }) => {
      const answer = await product.run("deploy-github", {
        ...options,
        env: { ...gh.env, ...options.env },
      });

      const leaked = gh.leaks(answer.output, Object.values(SECRETS));

      if (leaked.length > 0) {
        throw new Error(`Leaked: ${leaked.join(", ")}.`);
      }

      return answer;
    },
    asked: () => asked,
    writes: () => asked.flatMap(({ request }) => (request.startsWith("GET ") ? [] : [request])),
    refuse: (request, refusal) => refusals.set(request, refusal),
    forget: (request) => forgotten.add(request),
    stop: async () => {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      product.remove();
      gh.remove();
    },
  };
};
