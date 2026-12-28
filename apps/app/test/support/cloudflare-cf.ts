import * as fs from "node:fs";
// only: d1
import { join } from "node:path";
// end

import { Option, Schema } from "effect";

// only: d1
import type { Print } from "../../hosting/cloudflare/cf.ts";
// end
import type { Values } from "../../hosting/deploy.ts";

interface ApiRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: string;
}

const ErrorItem = Schema.Struct({
  code: Schema.optionalKey(Schema.Number),
  message: Schema.optionalKey(Schema.String),
});

const Envelope = Schema.Struct({
  success: Schema.optionalKey(Schema.Boolean),
  result: Schema.optionalKey(Schema.Json),
  errors: Schema.optionalKey(Schema.Array(ErrorItem)),
  messages: Schema.optionalKey(Schema.Array(Schema.Json)),
});

const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(Envelope));

const flagOf = (args: ReadonlyArray<string>, flag: string): string => {
  const index = args.indexOf(flag);

  return index === -1 ? "" : (args[index + 1] ?? "");
};

type RequestBuilder = (args: ReadonlyArray<string>) => ApiRequest | undefined;

const REQUESTS: RequestBuilder[] = [];

// only: postgres
const hyperdriveRequest: RequestBuilder = (args) => {
  if (args[0] !== "hyperdrive") {
    return undefined;
  }

  if (args[1] === "list") {
    const page = flagOf(args, "--page");
    const perPage = flagOf(args, "--per-page");

    return { method: "GET", path: `/hyperdrive/configs?page=${page}&per_page=${perPage}` };
  }

  if (args[1] === "create") {
    const file = flagOf(args, "--body:file");

    return { method: "POST", path: "/hyperdrive/configs", body: fs.readFileSync(file, "utf8") };
  }

  return args[1] === "get"
    ? { method: "GET", path: `/hyperdrive/configs/${args[2] ?? ""}` }
    : undefined;
};

REQUESTS.push(hyperdriveRequest);
// end

// only: d1
const d1Simple = (args: ReadonlyArray<string>): ApiRequest | undefined => {
  if (args[1] === "list") {
    const name = encodeURIComponent(flagOf(args, "--name"));
    const perPage = flagOf(args, "--per-page");

    return { method: "GET", path: `/d1/database?name=${name}&per_page=${perPage}` };
  }

  if (args[1] === "create") {
    return {
      method: "POST",
      path: "/d1/database",
      body: JSON.stringify({ name: flagOf(args, "--name") }),
    };
  }

  return args[1] === "get" ? { method: "GET", path: `/d1/database/${args[2] ?? ""}` } : undefined;
};

const d1Request: RequestBuilder = (args) => {
  if (args[0] !== "d1") {
    return undefined;
  }

  if (args[1] === "raw") {
    return {
      method: "POST",
      path: `/d1/database/${args[2] ?? ""}/raw`,
      body: JSON.stringify({ sql: flagOf(args, "--sql") }),
    };
  }

  if (args[1] === "time-travel" && args[2] === "get-bookmark") {
    return { method: "GET", path: `/d1/database/${args[3] ?? ""}/time_travel/bookmark` };
  }

  return d1Simple(args);
};

REQUESTS.push(d1Request);
// end

const requestFor = (args: ReadonlyArray<string>): ApiRequest => {
  for (const build of REQUESTS) {
    const request = build(args);

    if (request !== undefined) {
      return request;
    }
  }

  throw new Error(`Unsupported cf command: ${args.join(" ")}`);
};

class CfError extends Error {
  readonly stderr: string;

  constructor(stderr: string) {
    super("cf exited with status 1");
    this.stderr = stderr;
  }
}

const errorJson = (status: number, body: Option.Option<typeof Envelope.Type>): string => {
  const parsed = Option.getOrUndefined(body);
  const errors = parsed?.errors;
  const messages = parsed?.messages;
  const message = errors?.[0]?.message ?? "Cloudflare API request failed";
  const hint = status === 403 ? "Check your API token permissions" : undefined;

  return JSON.stringify({
    error: { kind: "api", message, status, errors, messages, hint },
  });
};

const callApi = async (values: Values, request: ApiRequest): Promise<Response> => {
  const base = values["CLOUDFLARE_API_BASE_URL"] ?? "";
  const account = values["CLOUDFLARE_ACCOUNT_ID"] ?? "";
  const token = values["CLOUDFLARE_API_TOKEN"] ?? "";
  const url = `${base}/accounts/${account}${request.path}`;
  const headers = new Headers({ authorization: `Bearer ${token}` });

  if (request.body === undefined) {
    return fetch(url, { method: request.method, headers });
  }

  headers.set("content-type", "application/json");

  return fetch(url, { method: request.method, headers, body: request.body });
};

// Fast in-process stand-in for `askCf`, speaking HTTP to the fake Cloudflare API server with the same
// endpoints and stdout/stderr JSON format as the real `cf` binary.
export const askFastCf = async (values: Values, args: ReadonlyArray<string>): Promise<string> => {
  const response = await callApi(values, requestFor(args));
  const raw = await response.text();
  const parsed = decodeEnvelope(raw);

  if (!response.ok || Option.isNone(parsed) || parsed.value.success === false) {
    throw new CfError(errorJson(response.status, parsed));
  }

  return JSON.stringify(parsed.value.result ?? null);
};

// only: d1
const applyOne = async (
  values: Values,
  id: string,
  dir: string,
  files: ReadonlyArray<string>,
): Promise<boolean> => {
  const [name, ...rest] = files;

  if (name === undefined) {
    return true;
  }

  const sql = `-- ${name}\n${fs.readFileSync(join(dir, name), "utf8")}`;

  const response = await callApi(values, {
    method: "POST",
    path: `/d1/database/${id}/query`,
    body: JSON.stringify({ sql }),
  });

  return response.ok ? applyOne(values, id, dir, rest) : false;
};

// Fast in-process stand-in for `runCf` on `d1 migrations apply`.
export const runFastCf = async (
  values: Values,
  args: ReadonlyArray<string>,
  _print: Print,
): Promise<boolean> => {
  if (args[0] !== "d1" || args[1] !== "migrations" || args[2] !== "apply") {
    throw new Error(`Unsupported cf run command: ${args.join(" ")}`);
  }

  const id = args[3] ?? "";
  const dir = flagOf(args, "--dir");

  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .toSorted();

  return applyOne(values, id, dir, files);
};
// end

const FAST_HANDLERS: string[] = [];

// only: d1
FAST_HANDLERS.push(`
if (args[0] === "d1" && args[1] === "migrations" && args[2] === "apply") {
  const id = args[3] ?? "";
  const dir = flag("--dir");
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).toSorted()) {
    const sql = "-- " + name + "\\n" + readFileSync(join(dir, name), "utf8");
    const res = await send("POST", "/d1/database/" + id + "/query", JSON.stringify({ sql }));
    if (!res.ok) fail(res.status, await res.text());
  }
  process.exit(0);
}
if (args[0] === "d1" && args[1] === "list") {
  req = ["GET", "/d1/database?name=" + encodeURIComponent(flag("--name")) + "&per_page=" + flag("--per-page")];
} else if (args[0] === "d1" && args[1] === "create") {
  req = ["POST", "/d1/database", JSON.stringify({ name: flag("--name") })];
} else if (args[0] === "d1" && args[1] === "get") {
  req = ["GET", "/d1/database/" + (args[2] ?? "")];
} else if (args[0] === "d1" && args[1] === "raw") {
  req = ["POST", "/d1/database/" + (args[2] ?? "") + "/raw", JSON.stringify({ sql: flag("--sql") })];
} else if (args[0] === "d1" && args[1] === "time-travel" && args[2] === "get-bookmark") {
  req = ["GET", "/d1/database/" + (args[3] ?? "") + "/time_travel/bookmark"];
}
`);
// end

// only: postgres
FAST_HANDLERS.push(`
if (args[0] === "hyperdrive" && args[1] === "list") {
  req = ["GET", "/hyperdrive/configs?page=" + flag("--page") + "&per_page=" + flag("--per-page")];
} else if (args[0] === "hyperdrive" && args[1] === "create") {
  req = ["POST", "/hyperdrive/configs", readFileSync(flag("--body:file"), "utf8")];
} else if (args[0] === "hyperdrive" && args[1] === "get") {
  req = ["GET", "/hyperdrive/configs/" + (args[2] ?? "")];
}
`);
// end

// Plain ESM script with zero external imports (~23ms startup) used by `cloudflare-product.ts` when a test
// does not need the real `cf` binary. Speaks the same HTTP API and stderr JSON format as real `cf`.
export const FAST_CF_SCRIPT = `
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const base = process.env.CLOUDFLARE_API_BASE_URL ?? "";
const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
const token = process.env.CLOUDFLARE_API_TOKEN ?? "";

const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? "" : (args[i + 1] ?? "");
};

const send = (method, path, body) =>
  fetch(base + "/accounts/" + account + path, {
    method,
    headers: {
      authorization: "Bearer " + token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body,
  });

const fail = (status, raw) => {
  let parsed;
  try { parsed = JSON.parse(raw); } catch {}
  const errors = Array.isArray(parsed?.errors) ? parsed.errors : undefined;
  const messages = Array.isArray(parsed?.messages) ? parsed.messages : undefined;
  const message = errors?.[0]?.message ?? "Cloudflare API request failed";
  const hint = status === 403 ? "Check your API token permissions" : undefined;
  console.error(JSON.stringify({ error: { kind: "api", message, status, errors, messages, hint } }));
  process.exit(1);
};

let req;
${FAST_HANDLERS.join("\n")}
if (req === undefined) {
  console.error("Unsupported cf command: " + args.join(" "));
  process.exit(1);
}

const res = await send(req[0], req[1], req[2]);
const raw = await res.text();
let parsed;
try { parsed = JSON.parse(raw); } catch {}
if (!res.ok || parsed === undefined || parsed.success === false) fail(res.status, raw);
process.stdout.write(JSON.stringify(parsed.result ?? null) + "\\n");
`;
