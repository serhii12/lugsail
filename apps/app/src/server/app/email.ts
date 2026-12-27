import type { EmailSender } from "../../../settings.ts";
import { emailLayer } from "../business/email/email.ts";
import { type Fetcher, platformFetch } from "./oidc.ts";
import type { EmailFactory } from "./services.ts";

// `send` takes the place of the network in the local modes and in tests.
export const resendEmail =
  ({ from, replyTo }: EmailSender, send: Fetcher = platformFetch): EmailFactory =>
  (env) =>
    emailLayer({
      from,
      replyTo,
      origin: env.APP_ORIGIN,
      apiKey: env.RESEND_API_KEY ?? "",
      request: send,
    });
