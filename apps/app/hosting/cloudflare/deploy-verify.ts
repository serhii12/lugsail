import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { Option, Schema } from "effect";

import { PRODUCTION_ORIGIN } from "../../settings.ts";
import { VERIFY_AGENT } from "./verify-agent.ts";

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
  // Cloudflare answered in place of the app, to see whether a person asks:
  // https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/
  readonly isChallenge: boolean;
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

// What the edge kept from this script.
const notChecked: string[] = [];

const CHALLENGED = "not checked, the edge challenged it";

const read = async (address: URL): Promise<{ answer?: Answer; failure?: string }> => {
  try {
    const response = await fetch(address, {
      headers: { "cache-control": "no-cache", "user-agent": VERIFY_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()))),
    });

    const [contentType = ""] = (response.headers.get("content-type") ?? "").split(";");

    const answer = {
      status: response.status,
      contentType: contentType.trim().toLowerCase(),
      isChallenge: response.headers.get("cf-mitigated") === "challenge",
    };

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
  ({ status, contentType, isChallenge, body }: Answer): string | undefined => {
    if (isChallenge) {
      return CHALLENGED;
    }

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
        [...tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gu)].map(
          ([, name = "", double, single, bare = ""]) =>
            [name.toLowerCase(), double ?? single ?? bare] as const,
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

// Undefined means that the expected version is ready, and that its first page has its styles, or that the
// edge let nobody look at them.
const askAll = async (): Promise<string | undefined> => {
  const ready = await ask(new URL("/api/health/ready", origin), readyProblem);

  if (ready.problem !== undefined) {
    return ready.problem;
  }

  const home = new URL("/", origin);
  const page = await ask(home, fileProblem("/", "text/html"));

  if (page.problem === CHALLENGED) {
    notChecked.push("/", "the stylesheet of /");

    return undefined;
  }

  if (page.problem !== undefined) {
    return page.problem;
  }

  const stylesheet = stylesheetOf(page.body, home);

  if (stylesheet === undefined) {
    return "/ links no stylesheet of its own origin";
  }

  const { problem } = await ask(stylesheet, fileProblem(stylesheet.pathname, "text/css"));

  if (problem === CHALLENGED) {
    notChecked.push(stylesheet.pathname);

    return undefined;
  }

  return problem;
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
    notChecked,
    asked,
  };

  await writeFile(RESULT_FILE, `${JSON.stringify(result, null, 2)}\n`);

  if (lastAnswer === undefined) {
    console.log(`Version ${expected} is ready at ${origin}.`);

    if (notChecked.length > 0) {
      const what =
        notChecked.length > 1 ? "/ and its stylesheet were" : `${notChecked.join("")} was`;

      console.log(
        `Warning: ${what} not checked, because the edge challenged this script. A rule of the zone, such as EDGE in settings.ts, challenges the country or the network of this machine. Open the page in a browser.`,
      );
    }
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
