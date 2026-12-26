import { Effect } from "effect";

import { StepFailed } from "../../jobs/jobs.ts";
import type { EmailContract } from "../email.ts";
import { sendMail, type SendRequest } from "./send.ts";
import { writeMail } from "./write.ts";

export interface EmailSettings {
  // Such as Harbor <hello@mail.harbor.example>, on a domain that Resend verified.
  readonly from: string;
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
