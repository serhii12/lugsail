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
  options: { origin: { type: "string" }, limit: { type: "string" } },
});

const [expected = ""] = positionals;
const limit = Number(values.limit ?? DEFAULT_LIMIT_SECONDS);

const origin =
  values.origin ??
  cloudflareConfig({ mode: "production", isPreview: false }).worker.env.APP_ORIGIN.value;

const decodeReady = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

const deadline = Date.now() + limit * 1_000;

const ask = async (): Promise<{ readonly version?: string; readonly answer: string }> => {
  try {
    const response = await fetch(new URL("/api/health/ready", origin), {
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())),
    });

    const body = await response.text();

    if (response.status !== 200) {
      return { answer: `HTTP ${response.status}` };
    }

    return Option.match(decodeReady(body), {
      onNone: () => ({ answer: "HTTP 200 without a version" }),
      onSome: ({ version }) => ({ version, answer: `version "${version}" is running` }),
    });
  } catch {
    return { answer: "none" };
  }
};

// Returns the last answer when the limit is reached first.
const waitForVersion = async (): Promise<string | undefined> => {
  const { version, answer } = await ask();

  if (version === expected) {
    return undefined;
  }

  if (Date.now() + PAUSE_MS >= deadline) {
    return answer;
  }

  await sleep(PAUSE_MS);

  return waitForVersion();
};

if (expected === "" || !(limit > 0)) {
  console.error(
    "Usage: node scripts/deploy-verify.ts <version> [--origin <url>] [--limit <seconds>]",
  );
  process.exitCode = 1;
} else {
  const lastAnswer = await waitForVersion();

  if (lastAnswer === undefined) {
    console.log(`Version ${expected} is ready at ${origin}.`);
  } else {
    console.error(
      `Version ${expected} was not ready at ${origin} within ${limit} seconds. Last answer: ${lastAnswer}.`,
    );
    process.exitCode = 1;
  }
}
