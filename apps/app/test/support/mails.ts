import type { FetchInit } from "../../src/server/app/oidc.ts";
import {
  email,
  EmailAddress,
  emailLayer,
  type Mail,
} from "../../src/server/business/email/email.ts";
import { APP_ORIGIN } from "./server.ts";

export const reportReady = email({
  name: "report_ready",
  does: "Tell a reader that the report is there.",
  values: ["name"],
  subject: "home.signedInAs",
  paragraphs: ["home.title", "home.signedInAs"],
  link: "landing.openApp",
});

export const ANA = EmailAddress.make("ana@reader.example");

export const mailTo = (
  change: Partial<Mail<typeof reportReady>> = {},
): Mail<typeof reportReady> => ({
  to: ANA,
  values: { name: "Ana" },
  path: "/r?id=secret-result",
  ...change,
});

export type Send = (url: string, init: FetchInit) => Promise<Response>;

export const emailThrough = (request: Send, replyTo: string | null = null) =>
  emailLayer({
    from: "hello@mail.harbor.example",
    replyTo,
    origin: APP_ORIGIN,
    apiKey: "re_marked",
    request,
  });
