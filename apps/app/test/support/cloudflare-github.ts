import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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

// What the real `gh api` does with its flags, its input and an error. Uses curl instead of spawning Node
// for every API call (~6ms vs ~65ms). $CALL is where the stand-in for `gh` keeps what it got.
const forwardWith = (base: string) => `
method=GET; host=""; input=""; path=""; headers=()
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --hostname) host="$2"; shift 2;;
    --method) method="$2"; shift 2;;
    --header) headers+=(-H "$2"); shift 2;;
    --input) input="$2"; shift 2;;
    -*) echo "unknown flag: $1" >&2; exit 1;;
    *) path="$1"; shift;;
  esac
done
body_file="$CALL-body"
if [ "$input" = "-" ]; then
  code=$(curl -sS -o "$body_file" -w '%{http_code}' -X "$method" "\${headers[@]}" -H "x-hostname: $host" --data-binary "@$CALL-stdin" "${base}/$path")
else
  code=$(curl -sS -o "$body_file" -w '%{http_code}' -X "$method" "\${headers[@]}" -H "x-hostname: $host" "${base}/$path")
fi
cat "$body_file"
if [ "$code" -lt 200 ] || [ "$code" -ge 300 ]; then
  msg=$(sed -n 's/^{"message":"\\([^"]*\\)".*/\\1/p' "$body_file")
  if [ -n "$msg" ]; then echo "gh: $msg (HTTP $code)" >&2; else echo "gh: HTTP $code" >&2; fi
  exit 1
fi
exit 0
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
  // Resets the repo, product and stand-in state so one harness can serve a whole file.
  readonly reset: () => void;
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
  const apiScript = forwardWith(`http://127.0.0.1:${port}`);

  product.git("remote", "add", "origin", `https://github.com/${REPO}.git`);

  const reset = () => {
    asked.length = 0;
    refusals.clear();
    forgotten.clear();
    Object.assign(held, newRepo());
    product.reset();
    product.write(RULESET_FILE, WANTED_TEXT);
    gh.reset();
    gh.on("api", apiScript);
  };

  reset();

  return {
    product,
    gh,
    held,
    reset,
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
