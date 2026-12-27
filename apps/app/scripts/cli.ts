// The command line of the API. It reads only /api/openapi.json, and calls the actions as that
// document says. It imports only node: modules, so it runs as a plain script.
//
//   node apps/app/scripts/cli.ts list
//   node apps/app/scripts/cli.ts describe <action>
//   node apps/app/scripts/cli.ts call <action> [--key] < input.json
//
// Settings: API_ORIGIN (https, or a loopback address), API_TOKEN and API_IDEMPOTENCY_KEY. A token
// and a key never come from an argument, so they stay out of the shell history.

// Exit 0: done, with JSON on stdout. 1: the server refused, with the problem on stderr.
// 2: nothing was sent, or no answer came, with { "code" } on stderr.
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

// A value of the input. Path and query values are sent as text. The body is sent as it is, and the
// server checks its types, so a list or an object in it is never read here.
type Scalar = boolean | number | string | null;

interface Input {
  readonly [key: string]: Scalar;
}

interface Schema {
  readonly properties?: Readonly<Record<string, Schema>>;
}

interface Parameter {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly required?: boolean;
  readonly "x-field"?: string;
}

interface Operation {
  readonly operationId: string;
  readonly summary: string;
  readonly security: ReadonlyArray<Readonly<Record<string, ReadonlyArray<string>>>>;
  readonly parameters?: ReadonlyArray<Parameter>;
  readonly requestBody?: {
    readonly content: { readonly "application/json": { readonly schema: Schema } };
  };
  readonly "x-action": {
    readonly allowed: string | ReadonlyArray<string>;
    readonly confirm: boolean;
    readonly once: boolean;
    readonly costs: boolean;
    readonly price: { readonly amount: number; readonly currency: string } | null;
    readonly refuses: ReadonlyArray<{
      readonly code: string;
      readonly status: number;
      readonly text: string;
    }>;
  };
}

interface Document {
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
}

interface Found {
  readonly method: string;
  readonly path: string;
  readonly operation: Operation;
}

// Where the input of a call goes. Path and query values are sent as text.
interface Places {
  readonly path: ReadonlyMap<string, string>;
  readonly query: ReadonlyMap<string, string>;
  readonly body: Readonly<Record<string, Scalar>>;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const failure = (code: string): Ended => ({
  exitCode: 2,
  stdout: "",
  stderr: `${JSON.stringify({ code })}\n`,
});

// Only https, or plain http to this machine. Nothing but the origin: no path, query or user name.
const originOf = (value: string | undefined): URL | null => {
  if (value === undefined || !URL.canParse(value)) {
    return null;
  }

  const url = new URL(value);

  const safe =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));

  return safe && url.pathname === "/" && url.search === "" && url.username === "" ? url : null;
};

const foundOf = ({ paths }: Document): ReadonlyArray<Found> =>
  Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      method: method.toUpperCase(),
      path,
      operation,
    })),
  );

const whoMay = ({ allowed }: Operation["x-action"]): string => {
  if (allowed === "anyone") {
    return "anyone";
  }

  return allowed === "signed-in" ? "anyone signed in" : [allowed].flat().join(", ");
};

const flagsOf = ({ "x-action": action }: Operation): ReadonlyArray<string> => {
  const price =
    action.price === null ? [] : [`price ${action.price.amount} ${action.price.currency}`];

  return [
    ...(action.once ? ["once"] : []),
    ...(action.confirm ? ["needs a person"] : []),
    ...price,
  ];
};

const bodyFieldsOf = (operation: Operation): ReadonlyArray<string> =>
  Object.keys(operation.requestBody?.content["application/json"].schema.properties ?? {});

const listOf = (found: ReadonlyArray<Found>): string =>
  found
    .map(({ method, path, operation }) => {
      const flags = flagsOf(operation);
      const tail = flags.length === 0 ? "" : ` (${flags.join(", ")})`;

      return `${operation.operationId}: ${operation.summary} ${whoMay(operation["x-action"])}. ${method} ${path}${tail}`;
    })
    .join("\n");

const describeOf = ({ method, path, operation }: Found): string => {
  const parameters = (operation.parameters ?? [])
    .filter((parameter) => parameter.in !== "header")
    .map((parameter) => {
      const required = parameter.required === true ? " (required)" : "";

      return `  ${parameter.in} ${parameter["x-field"] ?? parameter.name}${required}`;
    });

  const body = bodyFieldsOf(operation).map((field) => `  body ${field}`);

  const codes = operation["x-action"].refuses.map(
    ({ code, status, text }) => `  ${status} ${code}: ${text}`,
  );

  const flags = flagsOf(operation);

  return [
    `${operation.operationId}: ${operation.summary}`,
    `${method} ${path}`,
    `Who may: ${whoMay(operation["x-action"])}${flags.length === 0 ? "" : `. ${flags.join(", ")}`}`,
    "Input:",
    ...parameters,
    ...body,
    "Can refuse with:",
    ...codes,
  ].join("\n");
};

const parameterOf = (operation: Operation, key: string): Parameter | undefined =>
  (operation.parameters ?? []).find(
    (parameter) => parameter.in !== "header" && (parameter["x-field"] ?? parameter.name) === key,
  );

// Each key of the input goes to the address, the query or the body, by the name the document gives.
// Null when a key is none of them, or when the address lacks a value.
const placesOf = (operation: Operation, input: Input): Places | null => {
  const path = new Map<string, string>();
  const query = new Map<string, string>();
  const body: Record<string, Scalar> = {};

  for (const [key, value] of Object.entries(input)) {
    const parameter = parameterOf(operation, key);

    if (parameter?.in === "path") {
      path.set(parameter.name, String(value));
    } else if (parameter?.in === "query") {
      query.set(parameter.name, String(value));
    } else if (bodyFieldsOf(operation).includes(key)) {
      body[key] = value;
    } else {
      return null;
    }
  }

  const addressNames = (operation.parameters ?? []).filter((held) => held.in === "path");

  return addressNames.every((held) => path.has(held.name)) ? { path, query, body } : null;
};

const addressOf = (template: string, values: ReadonlyMap<string, string>): string =>
  template.replaceAll(/\{(\w+)\}/gu, (_all, name: string) =>
    encodeURIComponent(values.get(name) ?? ""),
  );

// The input must be one JSON object. A text that does not start with { is refused before parsing.
const inputOf = (text: string): Input | null => {
  const trimmed = text.trim() === "" ? "{}" : text.trim();

  if (!trimmed.startsWith("{")) {
    return null;
  }

  try {
    const value: Input = JSON.parse(trimmed);

    return value;
  } catch {
    return null;
  }
};

const documentOf = async (io: Io, origin: URL): Promise<Document | null> => {
  try {
    const response = await io.fetch(new URL("/api/openapi.json", origin), { redirect: "manual" });

    return response.ok ? await response.json() : null;
  } catch {
    return null;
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
  const body = inputOf(text);

  if (Number.isInteger(seconds) && seconds > 0 && body !== null) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${JSON.stringify({ ...body, retryAfterSeconds: seconds })}\n`,
    };
  }

  return { exitCode: 1, stdout: "", stderr: `${text}\n` };
};

// The key of a call. A once action needs one, and a call that says --key sends the one in the env.
const headersOf = (io: Io, operation: Operation): Headers | Ended => {
  const headers = new Headers();
  const wantsKey = io.args.includes("--key");

  if (operation["x-action"].once && !wantsKey) {
    return failure("key-required");
  }

  if (wantsKey) {
    const key = io.env.API_IDEMPOTENCY_KEY;

    if (key === undefined || key === "") {
      return failure("no-key");
    }

    headers.set("idempotency-key", key);
  }

  if (io.env.API_TOKEN !== undefined && operation.security.some((rule) => "bearer" in rule)) {
    headers.set("authorization", `Bearer ${io.env.API_TOKEN}`);
  }

  return headers;
};

const sendOf = async (io: Io, origin: URL, found: Found, input: Input): Promise<Ended> => {
  const { operation, method, path } = found;
  const places = placesOf(operation, input);
  const headers = headersOf(io, operation);

  if (places === null) {
    return failure("unknown-field");
  }

  if (!(headers instanceof Headers)) {
    return headers;
  }

  const url = new URL(addressOf(path, places.path), origin);

  for (const [name, value] of places.query) {
    url.searchParams.set(name, value);
  }

  const hasBody = operation.requestBody !== undefined;

  if (hasBody) {
    headers.set("content-type", "application/json");
  }

  try {
    const response = await io.fetch(url, {
      method,
      headers,
      body: hasBody ? JSON.stringify(places.body) : null,
      redirect: "manual",
    });

    return await answerOf(response);
  } catch {
    return failure("network");
  }
};

const runWith = async (io: Io, origin: URL, found: ReadonlyArray<Found>): Promise<Ended> => {
  const [command, name, ...rest] = io.args;

  if (command === "list" && name === undefined) {
    return { exitCode: 0, stdout: `${listOf(found)}\n`, stderr: "" };
  }

  const action = found.find((held) => held.operation.operationId === name);

  if (action === undefined) {
    return failure("unknown-action");
  }

  if (command === "describe" && rest.length === 0) {
    return { exitCode: 0, stdout: `${describeOf(action)}\n`, stderr: "" };
  }

  if (command !== "call" || !rest.every((flag) => flag === "--key")) {
    return failure("unknown-command");
  }

  const input = inputOf(await io.stdin());

  return input === null ? failure("malformed-input") : sendOf(io, origin, action, input);
};

export const runCli = async (io: Io): Promise<Ended> => {
  const origin = originOf(io.env.API_ORIGIN);

  if (origin === null) {
    return failure("origin-refused");
  }

  const document = await documentOf(io, origin);

  return document === null ? failure("network") : runWith(io, origin, foundOf(document));
};

if (import.meta.main) {
  const result = await runCli({
    args: process.argv.slice(2),
    env: {
      API_ORIGIN: process.env["API_ORIGIN"],
      API_TOKEN: process.env["API_TOKEN"],
      API_IDEMPOTENCY_KEY: process.env["API_IDEMPOTENCY_KEY"],
    },
    stdin: async () => {
      let text = "";

      for await (const chunk of process.stdin) {
        text += String(chunk);
      }

      return text;
    },
    fetch: globalThis.fetch,
  });

  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
