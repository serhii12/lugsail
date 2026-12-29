import { refusalOf } from "./deploy-report.ts";
import { target, valuesOf } from "./deploy-target.ts";

const plan = await target.plan(valuesOf(process.env));

for (const note of plan.notes) {
  console.log(note);
}

const refusal = refusalOf(plan, "pipeline");

if (refusal === undefined) {
  console.log("Ready to deploy.");
} else {
  console.error(refusal);
  process.exitCode = 1;
}
