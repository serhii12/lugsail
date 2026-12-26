import { Effect } from "effect";

import { implementJob, StepFailed } from "../../jobs/jobs.ts";
import { declaredEmails, Email, jobs } from "../email.ts";

export const sendEmail = implementJob(jobs.sendEmail, {
  write_mail: ({ input: { kind, to, values, path } }) => {
    const declared = declaredEmails().get(kind);

    // Also while an older version of the app still runs, so it is tried again.
    return declared === undefined
      ? Effect.fail(new StepFailed({ outcome: "retry", code: "unknown-mail" }))
      : Email.use((email) => email.write(declared, { to, values, path: path ?? undefined }));
  },
  send_mail: ({ made, key }) =>
    Email.use((email) => email.send(made("write_mail"), key)).pipe(Effect.as(null)),
});
