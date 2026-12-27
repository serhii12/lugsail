import type { Plan, Released, Step } from "../deploy.ts";

export const describeStep = (step: Step): string => {
  if (step.kind === "provision") {
    return `Make the ${step.what} ${step.name}.`;
  }

  return step.kind === "migrate"
    ? `Apply the migrations up to ${step.upTo}.`
    : "Put the build in front of visitors.";
};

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
export const refusalOf = ({ problems, steps }: Plan): string | undefined => {
  const missing = steps.flatMap((step) =>
    step.kind === "provision" ? [`Not made yet: ${step.what}, for ${step.name}.`] : [],
  );

  const all = [...problems, ...missing];

  return all.length === 0 ? undefined : notReady(all);
};

export const describeRelease = (released: Released): string => {
  if (released.kind === "released") {
    return "Cloudflare took the release.";
  }

  if (released.kind === "not-ready") {
    return notReady(released.problems);
  }

  if (released.kind === "needs-a-person") {
    return ["Only a person may do this:", ...released.steps.map(describeStep)].join("\n- ");
  }

  return released.kind === "failed"
    ? `Failed: ${describeStep(released.at)} ${released.reason}\nThe old release still answers visitors. ${doneText(released.done)}`
    : `The deploy did not end well, and nothing proves which release answers visitors. ${doneText(released.done)}`;
};
