import type { Step } from "../deploy.ts";
import { PLAN_NOT_CHECKED } from "./deploy-account.ts";
import { hostnameNotChecked } from "./deploy-hostname.ts";

// What a person is asked before a deploy. It names what the notes leave open: `cf` asks nobody, so this
// is the last moment to say no.
export const questionAfter = (
  notes: ReadonlyArray<string>,
  hostnames: ReadonlyArray<string>,
): string => {
  const isOpen = (start: string): boolean => notes.some((note) => note.startsWith(start));
  const unseen = hostnames.filter((hostname) => isOpen(hostnameNotChecked(hostname)));

  return [
    ...(isOpen(PLAN_NOT_CHECKED)
      ? ["The limits in cloudflare.config.ts need Workers Paid. Is it on?"]
      : []),
    ...unseen.map(
      (hostname) =>
        `If something else uses ${hostname}, this deploy takes it over. Is it free, or this app's already?`,
    ),
    "Shall this go to production? Type yes: ",
  ].join(" ");
};

// Before a run that only makes something. It deploys nothing, so it does not ask what a deploy asks.
export const questionToMake = ({ what, name }: Extract<Step, { kind: "provision" }>): string =>
  `This run only makes the ${what} ${name} in your Cloudflare account, and deploys nothing. Shall it be made? Type yes: `;
