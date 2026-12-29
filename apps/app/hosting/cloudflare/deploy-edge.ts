import { parseArgs } from "node:util";

import cloudflareConfig from "../../cloudflare.config.ts";
import { placeholderProblems } from "../../scripts/placeholders.ts";
import { EDGE } from "../../settings.ts";
import { describeChanges, describeRule, describeStop } from "./deploy-edge-report.ts";
import { changesTo, edgeProblems, edgeRules, type EdgeZone, liveZone, noRoomFor } from "./edge.ts";
import { hidden } from "./hide.ts";

const { print: isPrint, put: isPut } = parseArgs({
  options: {
    print: { type: "boolean", default: false },
    put: { type: "boolean", default: false },
  },
}).values;

const TOKEN = "CLOUDFLARE_EDGE_TOKEN";
const { [TOKEN]: token, CLOUDFLARE_ZONE_ID: zoneId, CLOUDFLARE_API_BASE_URL: api } = process.env;
const values = { [TOKEN]: token, CLOUDFLARE_ZONE_ID: zoneId, CLOUDFLARE_API_BASE_URL: api };

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });
const { domains } = worker;

const print = (text: string): void => {
  console.log(hidden(text, [TOKEN], values));
};

const refuse = (text: string): void => {
  console.error(hidden(text, [TOKEN], values));
  process.exitCode = 1;
};

const missing = (): ReadonlyArray<string> => [
  ...placeholderProblems({ name: worker.name, domains }),
  ...((token ?? "").trim() === ""
    ? [`${TOKEN} has no value. docs/deploy.md says how to make the token.`]
    : []),
  ...(/^[0-9a-f]{32}$/u.test(zoneId ?? "")
    ? []
    : ["CLOUDFLARE_ZONE_ID must be the ID of the zone, from its Overview page."]),
];

const rules = edgeRules(worker, EDGE);

const compare = async (zone: EdgeZone): Promise<void> => {
  const found = await zone.read();

  if (found.kind === "stopped") {
    refuse(describeStop(found.why, domains));

    return;
  }

  const changes = describeChanges(changesTo(found, rules));

  print(`Rules on the zone that are not from this repo: ${found.others}. Nothing changes them.`);

  const noRoom = noRoomFor(found, rules);

  if (noRoom !== undefined) {
    print(
      `The zone differs from this repo:\n${changes}\n"vp run edge --put" would write nothing. ${describeStop(noRoom, domains)}`,
    );

    return;
  }

  print(
    changes === ""
      ? "The zone holds the rules of this repo."
      : `The zone differs from this repo. "vp run edge --put" would do this:\n${changes}`,
  );
};

const put = async (zone: EdgeZone): Promise<void> => {
  const answer = await zone.put(rules);

  if (answer.kind === "same") {
    print("The zone holds the rules of this repo already. Nothing changed.");

    return;
  }

  const done = describeChanges(answer.done);

  print(done === "" ? "No change is confirmed." : `Done:\n${done}`);

  if (answer.kind === "stopped") {
    refuse(`Stopped. ${describeStop(answer.why, domains)}`);
  }
};

const problems = [...edgeProblems(worker, EDGE), ...(isPrint ? [] : missing())];

if (isPrint && isPut) {
  refuse("Use --print or --put, not both.");
} else if (problems.length > 0) {
  refuse(problems.join("\n"));
} else if (isPrint) {
  print(rules.map(describeRule).join("\n\n"));
} else {
  await (isPut ? put : compare)(liveZone(worker, values));
}
