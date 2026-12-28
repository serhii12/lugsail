import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { Option, Schema } from "effect";

import { PRODUCTION_ORIGIN } from "../../settings.ts";

// A first deploy also waits for the certificate of the new domain.
const DEFAULT_LIMIT_SECONDS = 300;
const PAUSE_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;

// In the folder of the app, because every script runs there. The deploy job keeps it with its run, where
// others can read it. So never put a header, a body or a value of the environment in it.
const RESULT_FILE = "deploy-verify.json";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  // Not strict: a value such as -1 must reach the usage text below.
  strict: false,
  options: { origin: { type: "string" }, limit: { type: "string" } },
});

const [expected = ""] = positionals;
const limit = Number(values["limit"] ?? DEFAULT_LIMIT_SECONDS);

const origin = String(values["origin"] ?? PRODUCTION_ORIGIN);

const decodeReady = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ status: Schema.Literal("ready"), version: Schema.String })),
);

const deadline = Date.now() + limit * 1_000;

const explain = (error: Error): string => {
  if (error.name === "TimeoutError") {
    return "too slow, no answer in time";
  }

  const { cause } = error;
  const code = cause instanceof Error && "code" in cause ? String(cause.code) : "no error code";

  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return `bad address (${code})`;
  }

  return /CERT|TLS|SSL|VERIFY/u.test(code)
    ? `bad certificate (${code})`
    : `no connection (${code})`;
};

interface Answer {
  readonly status: number;
  // Without its parameters, such as the charset.
  readonly contentType: string;
  readonly body: string;
}

interface Asked {
  readonly at: string;
  readonly path: string;
  // Both null when no answer came.
  readonly status: number | null;
  readonly contentType: string | null;
  readonly milliseconds: number;
  // Null when the answer was good.
  readonly problem: string | null;
}

const asked: Asked[] = [];

const read = async (address: URL): Promise<{ answer?: Answer; failure?: string }> => {
  try {
    const response = await fetch(address, {
      headers: { "cache-control": "no-cache" },
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()))),
    });

    const [contentType = ""] = (response.headers.get("content-type") ?? "").split(";");

    const answer = { status: response.status, contentType: contentType.trim().toLowerCase() };

    // Nobody reads the text of another status.
    if (response.status !== 200) {
      await response.body?.cancel();

      return { answer: { ...answer, body: "" } };
    }

    return { answer: { ...answer, body: await response.text() } };
  } catch (error) {
    return { failure: error instanceof Error ? explain(error) : "no connection" };
  }
};

// `problemOf` gives undefined for a good answer.
const ask = async (address: URL, problemOf: (answer: Answer) => string | undefined) => {
  const start = Date.now();
  const { answer, failure } = await read(address);
  const problem = answer === undefined ? failure : problemOf(answer);

  asked.push({
    at: new Date(start).toISOString(),
    path: address.pathname,
    status: answer?.status ?? null,
    contentType: answer?.contentType ?? null,
    milliseconds: Date.now() - start,
    problem: problem ?? null,
  });

  return { problem, body: answer?.body ?? "" };
};

const readyProblem = ({ status, body }: Answer): string | undefined => {
  if (status !== 200) {
    return `HTTP ${status}`;
  }

  return Option.match(decodeReady(body), {
    onNone: () => "HTTP 200, but not the answer of a ready app",
    onSome: ({ version }) =>
      version === expected ? undefined : `wrong version, "${version}" is running`,
  });
};

const fileProblem =
  (path: string, type: string) =>
  ({ status, contentType, body }: Answer): string | undefined => {
    if (status !== 200) {
      return `${path} gave HTTP ${status}`;
    }

    if (contentType !== type) {
      return `${path} gave "${contentType}", not ${type}`;
    }

    return body.trim() === "" ? `${path} is empty` : undefined;
  };

// The first stylesheet that a page takes from its own origin. The build puts a hash in its name.
const stylesheetOf = (html: string, page: URL): URL | undefined =>
  (html.match(/<link\b[^>]*>/giu) ?? [])
    .flatMap((tag) => {
      const attributes = new Map(
        [...tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map(
          ([, name = "", double, single]) => [name.toLowerCase(), double ?? single ?? ""] as const,
        ),
      );

      const isStylesheet = attributes
        .get("rel")
        ?.toLowerCase()
        .split(/\s+/u)
        .includes("stylesheet");

      const href = attributes.get("href")?.replaceAll("&amp;", "&") ?? "";

      return isStylesheet === true && URL.canParse(href, page) ? [new URL(href, page)] : [];
    })
    .find((address) => address.origin === page.origin);

// Undefined means that the expected version is ready, and that its first page has its styles.
const askAll = async (): Promise<string | undefined> => {
  const ready = await ask(new URL("/api/health/ready", origin), readyProblem);

  if (ready.problem !== undefined) {
    return ready.problem;
  }

  const home = new URL("/", origin);
  const page = await ask(home, fileProblem("/", "text/html"));

  if (page.problem !== undefined) {
    return page.problem;
  }

  const stylesheet = stylesheetOf(page.body, home);

  return stylesheet === undefined
    ? "/ links no stylesheet of its own origin"
    : (await ask(stylesheet, fileProblem(stylesheet.pathname, "text/css"))).problem;
};

// Returns the last answer when the limit is reached first.
const waitForVersion = async (): Promise<string | undefined> => {
  const answer = await askAll();

  if (answer === undefined || Date.now() + PAUSE_MS >= deadline) {
    return answer;
  }

  await sleep(PAUSE_MS);

  return waitForVersion();
};

const isUsable =
  expected !== "" &&
  Number.isFinite(limit) &&
  limit > 0 &&
  URL.canParse(origin) &&
  /^https?:$/u.test(new URL(origin).protocol);

if (isUsable) {
  const lastAnswer = await waitForVersion();

  const result = {
    version: expected,
    origin: new URL(origin).origin,
    verdict: lastAnswer === undefined ? "ready" : "not ready",
    lastProblem: lastAnswer ?? null,
    asked,
  };

  await writeFile(RESULT_FILE, `${JSON.stringify(result, null, 2)}\n`);

  if (lastAnswer === undefined) {
    console.log(`Version ${expected} is ready at ${origin}.`);
  } else {
    console.error(
      `Version ${expected} was not ready at ${origin} within ${limit} seconds. Last answer: ${lastAnswer}.`,
    );
    process.exitCode = 1;
  }
} else {
  console.error(
    "Usage: node hosting/cloudflare/deploy-verify.ts <version> [--origin <https://...>] [--limit <seconds>]",
  );
  process.exitCode = 1;
}
