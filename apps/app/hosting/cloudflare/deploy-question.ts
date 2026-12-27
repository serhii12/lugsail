import { PLAN_NOT_CHECKED } from "./deploy-account.ts";

// What a person is asked before a deploy. Nobody but this person can answer what the notes leave open.
export const questionAfter = (notes: ReadonlyArray<string>): string =>
  [
    ...(notes.some((note) => note.startsWith(PLAN_NOT_CHECKED))
      ? ["The limits in cloudflare.config.ts need Workers Paid. Is it on?"]
      : []),
    "Shall this go to production? Type yes: ",
  ].join(" ");
