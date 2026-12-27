import type { AccountPlan, Findings } from "./cloud.ts";

const START = "Not checked: whether the account has the Workers Paid plan.";

const NOT_CHECKED = `${START} The limits in cloudflare.config.ts need it.`;

const FREE =
  "The account has no Workers Paid plan, and the limits in cloudflare.config.ts need it. Cloudflare would refuse the upload, after the migrations ran. Turn the plan on in the Cloudflare dashboard.";

const FINDINGS: Readonly<Record<AccountPlan, Findings>> = {
  paid: { problems: [], notes: [] },
  free: { problems: [FREE], notes: [] },
  "not-checked": { problems: [], notes: [NOT_CHECKED] },
};

// The one place that says what the plan of the account means for a release.
export const judgePlan = (plan: AccountPlan): Findings => FINDINGS[plan];

// What a person is asked, after these notes of the plan.
export const questionAfter = (notes: ReadonlyArray<string>): string =>
  notes.some((note) => note.startsWith(START))
    ? "The limits in cloudflare.config.ts need Workers Paid. Is it on, and shall this go to production? Type yes: "
    : "Shall this go to production? Type yes: ";
