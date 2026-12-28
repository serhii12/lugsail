import type { Plan, Released, Runner, Step } from "../deploy.ts";

export const describeStep = (step: Step): string => {
  if (step.kind === "provision") {
    return `Make the ${step.what} ${step.name}.`;
  }

  return step.kind === "migrate"
    ? `Apply the migrations up to ${step.upTo}.`
    : "Put the build in front of visitors.";
};

// What a person does about a step that the pipeline may not run.
const describeForPerson = (step: Step): string =>
  step.kind === "provision"
    ? `The ${step.what} ${step.name} is not made yet, so run \`vp run deploy\` on your own machine, which makes it. Then commit its ID and push.`
    : describeStep(step);

const notReady = (problems: ReadonlyArray<string>): string =>
  [
    `Not ready to deploy. Problems: ${problems.length}`,
    ...problems.map((problem) => `- ${problem}`),
    "The steps are in docs/deploy.md.",
  ].join("\n");

const doneText = (done: ReadonlyArray<Step>): string =>
  done.length === 0
    ? "No step was done before it."
    : ["Done before it:", ...done.map((step) => `- ${describeStep(step)}`)].join("\n");

// Undefined when a release can start.
export const refusalOf = ({ problems, steps }: Plan, runner: Runner): string | undefined => {
  const missing = steps.flatMap((step) =>
    step.kind === "provision" && runner === "pipeline" ? [describeForPerson(step)] : [],
  );

  const all = [...problems, ...missing];

  return all.length === 0 ? undefined : notReady(all);
};

// `cf` uploads, then puts the version in front of visitors, then sets the domains and the cron. One of the
// last two can fail alone, and the check of the new version sees neither.
export const LOOK_FIRST =
  "This deploy failed, also when the version above is ready. The last error of cf names the step: the upload, the domain or the cron. Without the cron no job runs. After a failed upload, new secrets are not live. Repair that step before you try again.";

export const describeRelease = (released: Released): string => {
  if (released.kind === "released") {
    return "Cloudflare took the release.";
  }

  if (released.kind === "not-ready") {
    return notReady(released.problems);
  }

  if (released.kind === "needs-a-person") {
    return ["Only a person may do this:", ...released.steps.map(describeForPerson)].join("\n- ");
  }

  if (released.kind === "made") {
    return `${released.next}\nNothing was deployed.`;
  }

  return released.kind === "failed"
    ? `Failed: ${describeStep(released.at)} ${released.reason}\n${doneText(released.done)}`
    : `The deploy did not end well, and nothing proves which release answers visitors. ${doneText(released.done)}`;
};
