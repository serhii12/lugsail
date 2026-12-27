// app: the short Markdown list of the actions, for a person or an agent who reads it first. One line
// per action, then every code of a refusal with its status and its text.
import type { ListedAction } from "./manifest.ts";
import type { Texts } from "./openapi.ts";
import { STATUS } from "./refusals.ts";

const whoMayOf = (allowed: ListedAction["allowed"]): string => {
  if (allowed === "anyone") {
    return "anyone";
  }

  return allowed === "signed-in" ? "anyone signed in" : allowed.join(", ");
};

const lineOf = ({ name, does, route, allowed, confirm, price }: ListedAction): string => {
  const needs = confirm ? " Needs a person in the app." : "";

  const costs =
    price === null
      ? ""
      : ` Costs ${price.amount} ${price.currency}, in the smallest unit. Answers 402 until it is paid.`;

  return `- \`${name}\`: ${does} \`${route.method} ${route.path}\`. Who may: ${whoMayOf(allowed)}.${needs}${costs}`;
};

const HOW_TO = `## How to call

- The full list, with every field and the sign-in of each action, is in \`/api/openapi.json\`.
- Send JSON with \`content-type: application/json\`. The path and the query go in the address.
- An action that needs a person in the app refuses everyone else with \`needs-confirmation\`.
- A \`once\` action needs an \`idempotency-key\` header. Use the same key only to retry the same call.
`;

// What paymentProblem in problem.ts adds to the answer.
const HOW_TO_PAY = `
The answer has \`payment\`: \`pay\` is \`checkout\`, \`payAt\` is the page where a person pays, and \`id\` names the order. After that, the same call with the same \`idempotency-key\` gives the answer.
`;

const codeSection = (code: string, status: number, texts: Texts): string => {
  const text = texts.problems[code];

  if (text === undefined) {
    throw new Error(`${code} has no text in messages/en.json.`);
  }

  return `## ${code}\n\nStatus ${status}. ${text}\n${code === "payment-required" ? HOW_TO_PAY : ""}`;
};

export const actionListOf = (actions: ReadonlyArray<ListedAction>, texts: Texts): string => {
  // The codes of the API, then those that the actions here have of their own. Each one once.
  const own = actions
    .flatMap(({ refuses }) => refuses)
    .toSorted((a, b) => a.code.localeCompare(b.code))
    .map(({ code, status }) => [code, status] as const);

  const codes = [...new Map([...Object.entries(STATUS), ...own])].map(([code, status]) =>
    codeSection(code, status, texts),
  );

  return [
    "# The actions of the API",
    HOW_TO,
    "## The actions\n",
    ...actions.map(lineOf),
    "",
    "## The codes of a refusal\n",
    ...codes,
  ].join("\n");
};
