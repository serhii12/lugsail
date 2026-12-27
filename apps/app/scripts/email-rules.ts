import { mailAddressProblem } from "../src/server/app/settings-rules.ts";
import { placeholderProblems } from "./placeholders.ts";

const addressProblems = (setting: string, address: string): ReadonlyArray<string> => {
  const wrong = mailAddressProblem(address);

  return wrong === undefined
    ? placeholderProblems({ [setting]: address })
    : [`${setting} in settings.ts ${wrong}.`];
};

interface Addresses {
  readonly email: { readonly from: string; readonly replyTo: string | null } | null;
  readonly support: string | null;
}

// An app that writes mail and cannot send it fails in the background, where nobody looks.
export const emailProblems = (
  { email, support }: Addresses,
  mails: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  ...(email === null && mails.length > 0
    ? [`The app sends mail (${mails.join(", ")}), but EMAIL in settings.ts is null.`]
    : []),
  ...(email === null ? [] : addressProblems("EMAIL.from", email.from)),
  ...(email === null || email.replyTo === null
    ? []
    : addressProblems("EMAIL.replyTo", email.replyTo)),
  ...(support === null ? [] : addressProblems("SUPPORT_EMAIL", support)),
];
