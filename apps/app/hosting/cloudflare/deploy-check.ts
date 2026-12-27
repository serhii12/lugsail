import { refusalOf } from "./deploy-report.ts";
import { target } from "./deploy-target.ts";

const plan = await target.plan(process.env);

for (const note of plan.notes) {
  console.log(note);
}

const refusal = refusalOf(plan);

if (refusal === undefined) {
  console.log("Ready to deploy.");
} else {
  console.error(refusal);
  process.exitCode = 1;
}
