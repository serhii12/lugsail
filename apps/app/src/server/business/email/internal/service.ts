import { Effect } from "effect";

import { StepFailed } from "../../jobs/jobs.ts";
import type { EmailContract } from "../email.ts";
import { sendMail, type SendRequest } from "./send.ts";
import { writeMail } from "./write.ts";

export interface EmailSettings {
  // Such as hello@mail.harbor.example, on a domain that Resend verified. The name in front of it is the
  // name of the product, from the message files.
  readonly from: string;
  // Where an answer goes. Null leaves it at `from`.
  readonly replyTo: string | null;
  // Where the links go.
  readonly origin: string;
  readonly apiKey: string;
  readonly request: SendRequest;
}

const off = Effect.fail(new StepFailed({ outcome: "give-up", code: "mail-is-off" }));

export const emailFrom = (settings: EmailSettings | null): EmailContract =>
  settings === null
    ? { write: () => off, send: () => off }
    : {
        write: (kind, mail) => writeMail(settings, kind, mail),
        send: (mail, key) => sendMail(settings, mail, key),
      };
