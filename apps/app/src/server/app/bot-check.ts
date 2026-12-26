import { Option, Schema } from "effect";
import type { Context } from "hono";

import type { AppEnv } from "./env.ts";
import { type Fetcher, platformFetch } from "./oidc.ts";

// Says whether the browser behind a request passed a check against bots.
export type BotCheck = (c: Context<AppEnv>) => Promise<boolean>;

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TOKEN = 2_048;

const decodeVerdict = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ success: Schema.Boolean, "error-codes": Schema.Array(Schema.String) }),
  ),
);

const verdictOf = async (response: Response): Promise<string> =>
  Option.match(decodeVerdict(await response.text()), {
    onNone: () => "unreadable",
    onSome: ({ success, "error-codes": errors }) =>
      success ? "passed" : (errors[0] ?? "refused").slice(0, 64),
  });

// Cloudflare Turnstile. When Cloudflare does not answer, the call is refused, because the action
// behind it costs money. A token works once: a page needs a new one for each new idempotency key.
export const turnstile =
  (fetcher: Fetcher = platformFetch): BotCheck =>
  async (c) => {
    const token = c.req.header("cf-turnstile-response") ?? "";
    const ip = c.req.header("cf-connecting-ip");

    if (token === "" || token.length > MAX_TOKEN) {
      c.var.event.set("bot_check", "missing");

      return false;
    }

    const verdict = await fetcher(VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: c.env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
      redirect: "manual",
      signal: AbortSignal.any([c.var.signal, AbortSignal.timeout(5_000)]),
    }).then(verdictOf, () => "unreachable");

    c.var.event.set("bot_check", verdict);

    return verdict === "passed";
  };
