// Local modes and tests only: a fake Resend that keeps the mail. Never part of the production Worker.
import { Schema } from "effect";
import { Hono } from "hono";
import { html } from "hono/html";

import type { FetchInit } from "../app/oidc.ts";

const Sent = Schema.Struct({
  from: Schema.String,
  to: Schema.Tuple([Schema.String]),
  subject: Schema.String,
  text: Schema.String,
  html: Schema.String,
});

type Sent = typeof Sent.Type;

const decodeSent = Schema.decodeUnknownSync(Schema.fromJsonString(Sent));

interface Kept {
  readonly key: string;
  readonly body: string;
  readonly mail: Sent;
}

// It keeps a key as Resend does: the same body gets the first answer, another body is refused.
export const createFakeResend = () => {
  const mails: Kept[] = [];

  const api = new Hono().post("/emails", async (c) => {
    const [key, body] = [c.req.header("idempotency-key") ?? "", await c.req.text()];
    const known = mails.findIndex((kept) => kept.key === key);

    if ((c.req.header("user-agent") ?? "") === "") {
      return c.text("error code: 1010", 403);
    }

    if (c.req.header("authorization")?.startsWith("Bearer ") !== true) {
      return c.json({ name: "missing_api_key" }, 401);
    }

    if (known === -1) {
      mails.push({ key, body, mail: decodeSent(body) });
    } else if (mails[known]?.body !== body) {
      return c.json({ name: "invalid_idempotent_request" }, 409);
    }

    return c.json({ id: `mail-${known === -1 ? mails.length - 1 : known}` }, 200);
  });

  const pages = new Hono()
    .get("/", (c) =>
      c.html(
        html`<!doctype html>
          <title>Mail</title>
          <ul>
            ${mails.map(
              ({ mail }, index) =>
                html`<li><a href="/__e2e/mail/${index}">${mail.subject}</a> to ${mail.to[0]}</li>`,
            )}
          </ul>`,
      ),
    )
    .get("/:index", (c) => {
      const kept = mails[Number(c.req.param("index"))];

      return kept === undefined ? c.notFound() : c.html(kept.mail.html);
    });

  return {
    mails,
    pages,
    send: async (url: string, init: FetchInit) =>
      api.request(new URL(url).pathname, {
        method: init.method,
        headers: init.headers,
        body: init.body ?? null,
      }),
  };
};
