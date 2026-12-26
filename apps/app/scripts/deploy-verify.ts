import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { Option, Schema } from "effect";

import cloudflareConfig from "../cloudflare.config.ts";

// A first deploy also waits for the certificate of the new domain.
const DEFAULT_LIMIT_SECONDS = 300;
const PAUSE_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  // Not strict: a value such as -1 must reach the usage text below.
  strict: false,
  options: { origin: { type: "string" }, limit: { type: "string" } },
});

const [expected = ""] = positionals;
const limit = Number(values["limit"] ?? DEFAULT_LIMIT_SECONDS);

const origin = String(
  values["origin"] ??
    cloudflareConfig({ mode: "production", isPreview: false }).worker.env.APP_ORIGIN.value,
);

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

// Undefined means that the expected version is ready.
const ask = async (): Promise<string | undefined> => {
  try {
    const response = await fetch(new URL("/api/health/ready", origin), {
      headers: { "cache-control": "no-cache" },
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()))),
    });

    const body = await response.text();

    if (response.status !== 200) {
      return `HTTP ${response.status}`;
    }

    return Option.match(decodeReady(body), {
      onNone: () => "HTTP 200, but not the answer of a ready app",
      onSome: ({ version }) =>
        version === expected ? undefined : `wrong version, "${version}" is running`,
    });
  } catch (error) {
    return error instanceof Error ? explain(error) : "no connection";
  }
};

// Returns the last answer when the limit is reached first.
const waitForVersion = async (): Promise<string | undefined> => {
  const answer = await ask();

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
    "Usage: node scripts/deploy-verify.ts <version> [--origin <https://...>] [--limit <seconds>]",
  );
  process.exitCode = 1;
}
