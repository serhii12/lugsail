// The command line of the API. It reads only /api/openapi.json, and calls the actions as that
// document says. It imports only node: modules, so it runs as a plain script.
//
//   node apps/app/scripts/cli.ts list
//   node apps/app/scripts/cli.ts describe <action>
//   node apps/app/scripts/cli.ts call <action> [--key] < input.json
//
// Settings: API_ORIGIN (https, or a loopback address), API_TOKEN and API_IDEMPOTENCY_KEY. A token
// and a key never come from an argument, so they stay out of the shell history.

import { text as textOf } from "node:stream/consumers";

// Exit 0: done, with JSON on stdout, for `list` and `describe` too. 1: the server refused, with the
// problem on stderr. 2: nothing was sent, or no answer came, with { "code" } on stderr.
export interface Io {
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<
    Record<"API_ORIGIN" | "API_TOKEN" | "API_IDEMPOTENCY_KEY", string | undefined>
  >;
  readonly stdin: () => Promise<string>;
  // The one way out to the network. A test passes the app here.
  readonly fetch: (input: URL, init?: RequestInit) => Promise<Response>;
}

export interface Ended {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

type Json = boolean | number | string | null | ReadonlyArray<Json> | JsonObject;

interface JsonObject {
  readonly [key: string]: Json;
}

interface Content {
  readonly content?: { readonly "application/json": { readonly schema: JsonObject } };
}

interface Parameter extends JsonObject {
  readonly name: string;
  readonly in: string;
}

interface Operation {
  readonly operationId: string;
  readonly summary: string;
  readonly security: ReadonlyArray<JsonObject>;
  readonly parameters: ReadonlyArray<Parameter>;
  readonly requestBody?: Content;
  readonly responses: { readonly "2XX": Content };
  readonly "x-action": JsonObject;
}

interface Document {
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
  readonly components: { readonly schemas: JsonObject };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const failure = (code: string): Ended => ({
  exitCode: 2,
  stdout: "",
  stderr: `${JSON.stringify({ code })}\n`,
});

const done = (answer: Json): Ended => ({
  exitCode: 0,
  stdout: `${JSON.stringify(answer, null, 2)}\n`,
  stderr: "",
});

// Only https, or plain http to this machine. Nothing but the origin: no path, query, hash, user name
// or password.
const originOf = (value: string | undefined): URL | null => {
  if (value === undefined || !URL.canParse(value)) {
    return null;
  }

  const url = new URL(value);

  const safe =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));

  return safe && url.href === `${url.origin}/` ? url : null;
};

const isText = (value: Json | undefined): value is string =>
  value !== undefined && JSON.stringify(value).startsWith('"');

const schemaIn = ({ content }: Content): JsonObject | null =>
  content === undefined ? null : { ...content["application/json"].schema };

// The field of the input that gives a value of the address, which may have another name there.
const fieldOf = (parameter: Parameter): Json => parameter["x-field"] ?? parameter.name;

// An action, as the document describes it. `body` and `output` are JSON Schemas, or null for nothing.
const listedOf = (method: string, path: string, operation: Operation) => {
  const { operationId: name, summary: does, security, requestBody, responses } = operation;
  const parameters = [...operation.parameters];
  const texts = parameters.flatMap((held) => [held.name, held.in, fieldOf(held)]);

  if (![name, does, ...texts].every(isText)) {
    throw new TypeError("Not the document of an API that this command knows");
  }

  return {
    name,
    does,
    method: method.toUpperCase(),
    path,
    takesToken: security.some((rule) => Object.hasOwn(rule, "bearer")),
    parameters,
    body: requestBody === undefined ? null : schemaIn(requestBody),
    output: schemaIn(responses["2XX"]),
    rules: { ...operation["x-action"] },
  };
};

type Listed = ReturnType<typeof listedOf>;

// Reads everything that a command uses, so a document of another shape throws here and nowhere later.
const contractOf = ({ paths, components }: Document) => ({
  actions: Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => listedOf(method, path, operation)),
  ),
  schemas: { ...components.schemas },
});

type Contract = ReturnType<typeof contractOf>;

const summaryOf = ({ name, does, method, path, rules }: Listed): JsonObject => ({
  name,
  does,
  allowed: rules["allowed"] ?? null,
  method,
  path,
  once: rules["once"] === true,
  confirm: rules["confirm"] === true,
  price: rules["price"] ?? null,
});

const REF = /"\$ref":"#\/components\/schemas\/([^"]+)"/gu;

// The named schemas that a value refers to, and those that they refer to.
const schemasFor = (value: Json, schemas: JsonObject): JsonObject => {
  const used = new Map<string, Json>();
  const waiting = [value];

  for (const held of waiting) {
    for (const [, name = ""] of JSON.stringify(held).matchAll(REF)) {
      const schema = schemas[name];

      if (schema !== undefined && !used.has(name)) {
        used.set(name, schema);
        waiting.push(schema);
      }
    }
  }

  return Object.fromEntries(used);
};

// All that a caller needs, so that it reads nothing else. The schemas are as the document has them, and
// a $ref in them points into `components` here.
const describeOf = (action: Listed, { schemas }: Contract): JsonObject => {
  const { parameters, body, output, rules, takesToken } = action;

  return {
    ...summaryOf(action),
    costs: rules["costs"] === true,
    takesToken,
    parameters,
    body,
    output,
    refuses: rules["refuses"] ?? [],
    components: { schemas: schemasFor([...parameters, body, output], schemas) },
  };
};

// Each key of the input goes to the address, the query or the body, by the name the document gives.
// Null when a key is none of them, or when the address lacks a value.
const placesOf = (action: Listed, input: JsonObject) => {
  const placed = action.parameters.filter((parameter) => parameter.in !== "header");
  const fields = Object.keys(Object(action.body?.["properties"]));
  const path = new Map<string, string>();
  const query = new Map<string, string>();
  const body = new Map<string, Json>();

  for (const [key, value] of Object.entries(input)) {
    const parameter = placed.find((held) => fieldOf(held) === key);

    if (parameter !== undefined) {
      (parameter.in === "path" ? path : query).set(
        parameter.name,
        isText(value) ? value : JSON.stringify(value),
      );
    } else if (fields.includes(key)) {
      body.set(key, value);
    } else {
      return null;
    }
  }

  return placed.every((held) => held.in !== "path" || path.has(held.name))
    ? { path, query, body: Object.fromEntries(body) }
    : null;
};

// The address of a call, or null when it is not exactly this path on this origin: a URL parser takes
// "//other.example/x" for another host, and drops the step before "..". The token goes to this address.
const addressOf = (
  origin: URL,
  template: string,
  { path, query }: NonNullable<ReturnType<typeof placesOf>>,
): URL | null => {
  const address = template.replaceAll(/\{(\w+)\}/gu, (_all, name: string) =>
    encodeURIComponent(path.get(name) ?? ""),
  );

  const url = new URL(address, origin);

  if (url.origin !== origin.origin || url.pathname !== address) {
    return null;
  }

  for (const [name, value] of query) {
    url.searchParams.set(name, value);
  }

  return url;
};

// The input must be one JSON object. A text that does not start with { is refused before parsing.
const inputOf = (text: string): JsonObject | null => {
  const trimmed = text.trim() === "" ? "{}" : text.trim();

  if (!trimmed.startsWith("{")) {
    return null;
  }

  try {
    const value: JsonObject = JSON.parse(trimmed);

    return value;
  } catch {
    return null;
  }
};

const documentOf = async (io: Io, origin: URL): Promise<Contract | Ended> => {
  const sent = await io
    .fetch(new URL("/api/openapi.json", origin), { redirect: "manual" })
    .then((response) => (response.ok ? response.text() : null))
    .catch(() => null);

  try {
    return sent === null ? failure("network") : contractOf(JSON.parse(sent));
  } catch {
    return failure("malformed-document");
  }
};

// The answer of a call. Exit 1 keeps the problem as it came, and adds the Retry-After seconds.
const answerOf = async (response: Response): Promise<Ended> => {
  const text = await response.text();

  if (response.status >= 300 && response.status < 400) {
    return failure("redirect-refused");
  }

  if (response.ok) {
    return { exitCode: 0, stdout: `${text === "" ? "null" : text}\n`, stderr: "" };
  }

  const seconds = Number(response.headers.get("retry-after"));
  const body = Number.isInteger(seconds) && seconds > 0 ? inputOf(text) : null;

  const problem = body === null ? text : JSON.stringify({ ...body, retryAfterSeconds: seconds });

  return { exitCode: 1, stdout: "", stderr: `${problem}\n` };
};

// What a header may hold here. Anything else makes `Headers` throw, with the whole value in the text.
const VISIBLE = /^[!-~]+$/u;

// The key of a call. A once action needs one, and a call that says --key sends the one in the env.
const headersOf = ({ args, env }: Io, { rules, takesToken }: Listed): Headers | Ended => {
  const headers = new Headers();
  const { API_TOKEN: token = "", API_IDEMPOTENCY_KEY: key = "" } = env;

  if (args.includes("--key")) {
    if (!VISIBLE.test(key)) {
      return failure(key === "" ? "no-key" : "malformed-key");
    }

    headers.set("idempotency-key", key);
  } else if (rules["once"] === true) {
    return failure("key-required");
  }

  if (takesToken && token !== "") {
    if (!VISIBLE.test(token)) {
      return failure("malformed-token");
    }

    headers.set("authorization", `Bearer ${token}`);
  }

  return headers;
};

const sendOf = async (io: Io, origin: URL, action: Listed, input: JsonObject): Promise<Ended> => {
  const places = placesOf(action, input);

  if (places === null) {
    return failure("unknown-field");
  }

  const headers = headersOf(io, action);

  if (!(headers instanceof Headers)) {
    return headers;
  }

  const url = addressOf(origin, action.path, places);

  if (url === null) {
    return failure("address-refused");
  }

  if (action.body !== null) {
    headers.set("content-type", "application/json");
  }

  try {
    const response = await io.fetch(url, {
      method: action.method,
      headers,
      body: action.body === null ? null : JSON.stringify(places.body),
      redirect: "manual",
    });

    return await answerOf(response);
  } catch {
    return failure("network");
  }
};

const runWith = async (io: Io, origin: URL, contract: Contract): Promise<Ended> => {
  const [command, name, ...rest] = io.args;

  if (command === "list" && name === undefined) {
    return done(contract.actions.map(summaryOf));
  }

  const action = contract.actions.find((held) => held.name === name);

  if (action === undefined) {
    return failure("unknown-action");
  }

  if (command === "describe" && rest.length === 0) {
    return done(describeOf(action, contract));
  }

  if (command !== "call" || !rest.every((flag) => flag === "--key")) {
    return failure("unknown-command");
  }

  const input = inputOf(await io.stdin());

  return input === null ? failure("malformed-input") : sendOf(io, origin, action, input);
};

// Never fails, and never shows the text of an exception, which can hold a token or a key.
export const runCli = async (io: Io): Promise<Ended> => {
  try {
    const origin = originOf(io.env.API_ORIGIN);

    if (origin === null) {
      return failure("origin-refused");
    }

    const contract = await documentOf(io, origin);

    return "exitCode" in contract ? contract : await runWith(io, origin, contract);
  } catch {
    return failure("unexpected");
  }
};

if (import.meta.main) {
  const result = await runCli({
    args: process.argv.slice(2),
    env: {
      API_ORIGIN: process.env["API_ORIGIN"],
      API_TOKEN: process.env["API_TOKEN"],
      API_IDEMPOTENCY_KEY: process.env["API_IDEMPOTENCY_KEY"],
    },
    stdin: () => textOf(process.stdin),
    fetch: globalThis.fetch,
  });

  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
