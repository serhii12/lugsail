import { Effect } from "effect";

import { implementJob, StepFailed } from "../../jobs/jobs.ts";
import { declaredEmails, Email, jobs } from "../email.ts";

export const sendEmail = implementJob(jobs.sendEmail, {
  write_mail: ({ input: { kind, to, values, path } }) => {
    const declared = declaredEmails().get(kind);

    // Another release may know it.
    return declared === undefined
      ? Effect.fail(new StepFailed({ outcome: "not-here", code: "unknown-mail" }))
      : Email.use((email) => email.write(declared, { to, values, path: path ?? undefined }));
  },
  send_mail: ({ made, key }) =>
    Email.use((email) => email.send(made("write_mail"), key)).pipe(Effect.as(null)),
});
