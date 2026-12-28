import { inOrder } from "./deploy-github-api.ts";
import { readWanted, type Wanted } from "./deploy-github-ruleset.ts";
import type { Outcome, Setting } from "./deploy-github-setting.ts";
import { lookAtSettings } from "./deploy-github-settings.ts";
import { findRepo } from "./github.ts";
import { ended, type Ended, type Io, refusal, runForPerson } from "./person.ts";
import { Stop } from "./stop.ts";

const isRight = ({ changes }: Setting): boolean => changes.length === 0;

const namesOf = (settings: ReadonlyArray<Setting>): ReadonlyArray<string> =>
  settings.map(({ name }) => name);

const describePlan = (repo: string, settings: ReadonlyArray<Setting>): string =>
  [
    `The settings of ${repo} on GitHub:`,
    ...settings.flatMap(({ name, changes }) =>
      changes.length === 0
        ? [`- ${name}: right already`]
        : [`- ${name}:`, ...changes.map((change) => `  - ${change}`)],
    ),
  ].join("\n");

const AGAIN = "Run it again: each step is safe to repeat.";

type Outcomes = ReadonlyMap<string, Outcome["kind"]>;

// What GitHub has and has not, after a refusal in the middle.
const describeHalf = (settings: ReadonlyArray<Setting>, outcomes: Outcomes): string => {
  const isSet = (setting: Setting): boolean =>
    isRight(setting) || ["set", "kept"].includes(outcomes.get(setting.name) ?? "");

  const set = namesOf(settings.filter(isSet)).join(", ");
  const open = namesOf(settings.filter((setting) => !isSet(setting))).join(", ");

  return `Set: ${set || "nothing"}.\nNot set, or only in part: ${open}.\n${AGAIN}`;
};

// One after the other, and the first refusal ends it.
const writeAll = async (settings: ReadonlyArray<Setting>, tell: Io["tell"]): Promise<Outcomes> => {
  const outcomes = new Map<string, Outcome["kind"]>();
  const open = settings.filter((setting) => !isRight(setting));

  await inOrder(open, async ({ name, write }) => {
    const outcome = await write();

    outcomes.set(name, outcome.kind);

    if (outcome.kind !== "set") {
      tell(outcome.says);
    }
  }).catch((error: Error) => {
    throw error instanceof Stop
      ? new Stop(`${error.message}\n${describeHalf(settings, outcomes)}`)
      : error;
  });

  return outcomes;
};

const readBack = (repo: string, wanted: Wanted): Promise<ReadonlyArray<Setting>> =>
  lookAtSettings(repo, wanted).catch((error: Error) => {
    throw error instanceof Stop
      ? new Stop(`${error.message}\nThe writes are done, but nobody has checked them. ${AGAIN}`)
      : error;
  });

const act = async (io: Io): Promise<Ended> => {
  const [wanted, { name: repo }] = await Promise.all([readWanted(), findRepo()]);
  const settings = await lookAtSettings(repo, wanted);

  io.tell(describePlan(repo, settings));

  const finish = (outcomes: Outcomes): Ended => {
    const named = (...kinds: ReadonlyArray<Outcome["kind"] | undefined>) =>
      namesOf(settings.filter(({ name }) => kinds.includes(outcomes.get(name))));

    const result = {
      repo,
      changed: named("set"),
      unchanged: named(undefined, "kept"),
      notPossible: named("impossible"),
    };

    return { exitCode: 0, stdout: `${JSON.stringify(result)}\n` };
  };

  if (settings.every(isRight)) {
    io.tell("Nothing changed: all of it is right already.");

    return finish(new Map());
  }

  const refused = await refusal(io, "Shall this be set? Type yes: ");

  if (refused !== undefined) {
    return refused;
  }

  const outcomes = await writeAll(settings, io.tell);

  // What has its own sentence already is not said twice.
  const isExplained = ({ name }: Setting): boolean =>
    ["impossible", "locked"].includes(outcomes.get(name) ?? "");

  const wrong = (await readBack(repo, wanted)).filter(
    (setting) => !isRight(setting) && !isExplained(setting),
  );

  if (wrong.length > 0) {
    io.tell(
      `GitHub took the writes, but this is still not right: ${namesOf(wrong).join(", ")}. ${AGAIN}`,
    );
  }

  if (wrong.length > 0 || [...outcomes.values()].includes("locked")) {
    return ended(1);
  }

  io.tell("Done, and read back from GitHub.");

  return finish(outcomes);
};

// Sets up the GitHub side of a project. Only for a person.
export const runDeployGithub = (io: Io): Promise<Ended> =>
  runForPerson(
    io,
    {
      name: "vp run deploy:github",
      secrets: [],
      notInPipeline: "A pipeline must never hold a login that can change the rules for itself.",
    },
    act,
  );
