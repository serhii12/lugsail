import { Option, Schema } from "effect";
import type { Context } from "hono";

import type { AppEnv } from "./env.ts";
import { type Fetcher, platformFetch } from "./oidc.ts";

// Says whether the browser behind a request passed a check against bots, for this one action.
export type BotCheck = (c: Context<AppEnv>, action: string) => Promise<boolean>;

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TOKEN = 2_048;

const decodeVerdict = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.Boolean,
      "error-codes": Schema.Array(Schema.String),
      hostname: Schema.optionalKey(Schema.String),
      action: Schema.optionalKey(Schema.String),
    }),
  ),
);

type Verdict = Option.Option.Value<ReturnType<typeof decodeVerdict>>;

const reasonOf = (verdict: Verdict, hostname: string, action: string): string => {
  if (!verdict.success) {
    return (verdict["error-codes"][0] ?? "refused").slice(0, 64);
  }

  if (verdict.hostname !== hostname) {
    return "other-hostname";
  }

  return verdict.action === action ? "passed" : "other-action";
};

// Cloudflare Turnstile. When Cloudflare does not answer, the call is refused, because the action
// behind it costs money. A token works once: a page needs a new one for each new idempotency key.
export const turnstile =
  (fetcher: Fetcher = platformFetch): BotCheck =>
  async (c, action) => {
    const token = c.req.header("cf-turnstile-response") ?? "";
    const ip = c.req.header("cf-connecting-ip");

    if (token === "" || token.length > MAX_TOKEN) {
      c.var.event.set("bot_check", "missing");

      return false;
    }

    const { hostname } = new URL(c.env.APP_ORIGIN);

    const reason = await fetcher(VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: c.env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
      redirect: "manual",
      signal: AbortSignal.any([c.var.signal, AbortSignal.timeout(5_000)]),
    })
      .then(async (response) =>
        Option.match(decodeVerdict(await response.text()), {
          onNone: () => "unreadable",
          onSome: (verdict) => reasonOf(verdict, hostname, action),
        }),
      )
      .catch(() => "unreachable");

    c.var.event.set("bot_check", reason);

    return reason === "passed";
  };
