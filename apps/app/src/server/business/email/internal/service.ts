import { Effect } from "effect";

import { StepFailed } from "../../jobs/jobs.ts";
import type { EmailContract } from "../email.ts";
import { sendMail, type SendRequest } from "./send.ts";
import { writeMail } from "./write.ts";

export interface EmailSettings {
  // On a domain that Resend verified.
  readonly from: string;
  readonly replyTo: string | null;
  readonly origin: string;
  readonly apiKey: string;
  readonly request: SendRequest;
}

// During a deploy, the other release may have mail on.
const off = Effect.fail(new StepFailed({ outcome: "not-here", code: "mail-is-off" }));

export const emailFrom = (settings: EmailSettings | null): EmailContract =>
  settings === null
    ? { write: () => off, send: () => off }
    : {
        write: (kind, mail) => writeMail(settings, kind, mail),
        send: (mail, key) => sendMail(settings, mail, key),
      };
