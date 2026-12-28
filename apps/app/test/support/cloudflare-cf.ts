import * as fs from "node:fs";
// only: d1
import { join } from "node:path";
// end

// only: d1
import type { Print } from "../../hosting/cloudflare/cf.ts";
// end
import type { Values } from "../../hosting/deploy.ts";

// Tests import this file, and `cloudflare-product.ts` also starts it as a program, many times. So it loads
// no package: Effect alone would take longer than all the rest.

interface ApiRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: string;
}

interface Input {
  // What stands between the words and the flags, such as an ID.
  readonly operand: string;
  readonly flag: (name: string) => string;
}

interface Command {
  readonly words: ReadonlyArray<string>;
  readonly takesOperand?: boolean;
  // Each one takes a value.
  readonly flags?: ReadonlyArray<string>;
  // More than one for a command that asks once for each file.
  readonly requests: (input: Input) => ReadonlyArray<ApiRequest>;
}

const COMMANDS: Command[] = [];

// only: postgres
COMMANDS.push(
  {
    words: ["hyperdrive", "list"],
    flags: ["--page", "--per-page"],
    requests: ({ flag }) => [
      {
        method: "GET",
        path: `/hyperdrive/configs?page=${flag("--page")}&per_page=${flag("--per-page")}`,
      },
    ],
  },
  {
    words: ["hyperdrive", "create"],
    flags: ["--body:file"],
    requests: ({ flag }) => [
      {
        method: "POST",
        path: "/hyperdrive/configs",
        body: fs.readFileSync(flag("--body:file"), "utf8"),
      },
    ],
  },
  {
    words: ["hyperdrive", "get"],
    takesOperand: true,
    requests: ({ operand }) => [{ method: "GET", path: `/hyperdrive/configs/${operand}` }],
  },
);
// end

// only: d1
const APPLY = ["d1", "migrations", "apply"];

COMMANDS.push(
  {
    words: ["d1", "list"],
    flags: ["--name", "--per-page"],
    requests: ({ flag }) => [
      {
        method: "GET",
        path: `/d1/database?name=${encodeURIComponent(flag("--name"))}&per_page=${flag("--per-page")}`,
      },
    ],
  },
  {
    words: ["d1", "create"],
    flags: ["--name"],
    requests: ({ flag }) => [
      { method: "POST", path: "/d1/database", body: JSON.stringify({ name: flag("--name") }) },
    ],
  },
  {
    words: ["d1", "get"],
    takesOperand: true,
    requests: ({ operand }) => [{ method: "GET", path: `/d1/database/${operand}` }],
  },
  {
    words: ["d1", "raw"],
    takesOperand: true,
    flags: ["--sql"],
    requests: ({ operand, flag }) => [
      {
        method: "POST",
        path: `/d1/database/${operand}/raw`,
        body: JSON.stringify({ sql: flag("--sql") }),
      },
    ],
  },
  {
    words: ["d1", "time-travel", "get-bookmark"],
    takesOperand: true,
    requests: ({ operand }) => [
      { method: "GET", path: `/d1/database/${operand}/time_travel/bookmark` },
    ],
  },
  {
    words: APPLY,
    takesOperand: true,
    flags: ["--mode", "--dir"],
    requests: ({ operand, flag }) =>
      fs
        .readdirSync(flag("--dir"))
        .filter((name) => name.endsWith(".sql"))
        .toSorted()
        .map((name) => ({
          method: "POST",
          path: `/d1/database/${operand}/query`,
          body: JSON.stringify({
            sql: `-- ${name}\n${fs.readFileSync(join(flag("--dir"), name), "utf8")}`,
          }),
        })),
  },
);
// end

// Refuses what the real `cf` might not take, so a wrong flag never passes a test.
const flagsOf = (
  { flags = [] }: Command,
  args: ReadonlyArray<string>,
): ReadonlyMap<string, string> => {
  const found = new Map<string, string>();

  for (let index = 0; index < args.length; index += 2) {
    const [name = "", value] = args.slice(index, index + 2);

    if (!flags.includes(name) || value === undefined) {
      throw new Error(`Unsupported cf flag: ${name}`);
    }

    found.set(name, value);
  }

  return found;
};

const requestsFor = (args: ReadonlyArray<string>): ReadonlyArray<ApiRequest> => {
  const command = COMMANDS.find(({ words }) => words.every((word, index) => args[index] === word));

  if (command === undefined) {
    throw new Error(`Unsupported cf command: ${args.join(" ")}`);
  }

  const rest = args.slice(command.words.length);
  const operand = command.takesOperand === true ? (rest.shift() ?? "") : "";
  const flags = flagsOf(command, rest);

  return command.requests({ operand, flag: (name) => flags.get(name) ?? "" });
};

class CfError extends Error {
  readonly stderr: string;

  constructor(stderr: string) {
    super("cf exited with status 1");
    this.stderr = stderr;
  }
}

const listOf = <T>(value: T): T | undefined => (Array.isArray(value) ? value : undefined);

const parse = (raw: string) => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

const errorJson = (status: number, answer: ReturnType<typeof parse>): string => {
  const [errors, messages] = [listOf(answer?.errors), listOf(answer?.messages)];
  const message = errors?.[0]?.message ?? "Cloudflare API request failed";
  const hint = status === 403 ? "Check your API token permissions" : undefined;

  return JSON.stringify({ error: { kind: "api", message, status, errors, messages, hint } });
};

const send = (values: Values, { method, path, body }: ApiRequest): Promise<Response> => {
  const base = values["CLOUDFLARE_API_BASE_URL"] ?? "";
  const account = values["CLOUDFLARE_ACCOUNT_ID"] ?? "";
  const headers = new Headers({ authorization: `Bearer ${values["CLOUDFLARE_API_TOKEN"] ?? ""}` });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return fetch(`${base}/accounts/${account}${path}`, {
    method,
    headers,
    ...(body !== undefined && { body }),
  });
};

const callApi = async (values: Values, request: ApiRequest): Promise<string> => {
  const response = await send(values, request);
  const answer = parse(await response.text());

  if (!response.ok || answer === undefined || answer?.success === false) {
    throw new CfError(errorJson(response.status, answer));
  }

  return JSON.stringify(answer?.result ?? null);
};

// Fast stand-in for `askCf`, speaking HTTP to the fake Cloudflare API server with the same endpoints and
// stdout/stderr JSON format as the real `cf` binary.
export const askFastCf = async (values: Values, args: ReadonlyArray<string>): Promise<string> => {
  // One after the other, as migrations need.
  return requestsFor(args).reduce<Promise<string>>(
    (before, request) => before.then(() => callApi(values, request)),
    Promise.resolve(""),
  );
};

// only: d1
// Fast in-process stand-in for `runCf` on `d1 migrations apply`.
export const runFastCf = async (
  values: Values,
  args: ReadonlyArray<string>,
  _print: Print,
): Promise<boolean> => {
  if (APPLY.some((word, index) => args[index] !== word)) {
    throw new Error(`Unsupported cf run command: ${args.join(" ")}`);
  }

  try {
    await askFastCf(values, args);

    return true;
  } catch (error) {
    if (error instanceof CfError) {
      return false;
    }

    throw error;
  }
};
// end

if (import.meta.main) {
  try {
    process.stdout.write(`${await askFastCf(process.env, process.argv.slice(2))}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof CfError ? error.stderr : String(error)}\n`);
    process.exitCode = 1;
  }
}
