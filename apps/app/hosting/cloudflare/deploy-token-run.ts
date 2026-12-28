import type { Values } from "../deploy.ts";
import { isPipeline, valuesFrom } from "./cf.ts";
import { CloudflareFailure } from "./deploy-api.ts";
import {
  createToken,
  deleteToken,
  describeFailure,
  findGrants,
  findZone,
  isActive,
  type Made,
  tokensNamed,
  type Zone,
} from "./deploy-token-account.ts";
import {
  checkEnvironment,
  ENVIRONMENT,
  findRepo,
  GH_SECRETS,
  putInGitHub,
  type Repo,
} from "./deploy-token-github.ts";
import { Stop } from "./deploy-token-stop.ts";
import { hidden } from "./hide.ts";
import { type Grant, isForZone, type Right } from "./token-rights.ts";

const TOKEN = "CLOUDFLARE_API_TOKEN";
const ACCOUNT = "CLOUDFLARE_ACCOUNT_ID";

interface Io {
  readonly args: ReadonlyArray<string>;
  readonly env: Values;
  // One line from the person. Undefined when nobody is there.
  readonly ask: (question: string) => Promise<string | undefined>;
  // A line for the person, with no secret in it.
  readonly tell: (line: string) => void;
}

interface App {
  readonly domains: ReadonlyArray<string>;
  readonly rights: ReadonlyArray<Right> | undefined;
}

// Exit 0: done, with one JSON value on stdout. 1: refused or failed. 2: a wrong argument, or nobody there to
// say yes, and nothing changed.
interface Ended {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
}

const ended = (exitCode: 1 | 2): Ended => ({ exitCode, stdout: "" });

// All that a run needs to know before it makes something.
interface Plan {
  readonly name: string;
  readonly repo: Repo;
  readonly zone: Zone;
  readonly grants: ReadonlyArray<Grant>;
  // The IDs of the tokens of earlier runs.
  readonly old: ReadonlyArray<string>;
}

// A second run finds the token of the first by this name.
const nameFor = ({ name }: Repo): string => `GitHub deploys of ${name}`;

const checkValues = (values: Values): void => {
  if ((values[TOKEN] ?? "").trim() === "") {
    throw new Stop(`${TOKEN} has no value. Step 4 of docs/deploy.md says which token it takes.`);
  }

  if (!/^[0-9a-f]{32}$/u.test(values[ACCOUNT] ?? "")) {
    throw new Stop(`${ACCOUNT} must be the ID of the Cloudflare account.`);
  }
};

const look = async ({ domains, rights }: App, values: Values): Promise<Plan> => {
  checkValues(values);

  const repo = await findRepo();

  await checkEnvironment(repo);

  const zone = await findZone(domains, values);

  if (rights === undefined) {
    throw new Stop("hosting/cloudflare/token-rights.ts names no right for this database.");
  }

  const grants = await findGrants(rights, values);
  const name = nameFor(repo);

  return { name, repo, zone, grants, old: await tokensNamed(name, values) };
};

const describePlan = ({ name, repo, zone, grants, old }: Plan, values: Values): string =>
  [
    "This makes a Cloudflare token for the deploys from GitHub, and puts it there.",
    `- Name: ${name}`,
    `- Account: ${zone.owner} (${values[ACCOUNT] ?? ""})`,
    `- Zone: ${zone.name}`,
    ...grants.map(
      (grant) => `- Right: ${grant.name}, on the ${isForZone(grant) ? "zone" : "whole account"}`,
    ),
    `- GitHub: the environment ${ENVIRONMENT} of ${repo.name}`,
    ...(old.length === 0
      ? ["- Old tokens with this name: none"]
      : [
          `- Old tokens with this name, which it then deletes: ${old.join(", ")}`,
          "A deploy that runs at that moment can fail, and you may run it again.",
        ]),
  ].join("\n");

// Undefined when the person said yes.
const refusal = async ({ args, ask, tell }: Io): Promise<Ended | undefined> => {
  const answer = args.includes("--yes") ? "yes" : await ask("Shall it be made? Type yes: ");

  if (answer === undefined) {
    tell("\nNobody answered, so nothing changed. Add --yes to run without a question.");

    return ended(2);
  }

  if (answer.trim() !== "yes") {
    tell("Nothing changed.");

    return ended(1);
  }

  return undefined;
};

const make = async ({ name, grants, zone }: Plan, values: Values): Promise<Made> => {
  const unclear = `A token with the name "${name}" can be there now, and nobody has its value. Run this again: it deletes that one.`;

  const made = await createToken(name, grants, zone, values).catch((error: Error) => {
    throw error instanceof CloudflareFailure && error.kind === "outage"
      ? new Stop(`${error.message} ${unclear}`)
      : error;
  });

  if (made === undefined) {
    throw new Stop(`The answer of Cloudflare could not be read. ${unclear}`);
  }

  return made;
};

const HALF_DONE = "Until this command has ended well, a deploy can fail. Run it again.";

// Gives what went wrong. This is the only place that the new token goes to: Cloudflare to verify it, and `gh`
// on stdin.
const handOver = async (made: Made, repo: Repo, values: Values): Promise<string | undefined> => {
  const hide = (text: string): string => hidden(text, ["NEW_TOKEN"], { NEW_TOKEN: made.value });

  try {
    if (made.value === "" || !(await isActive(made, values))) {
      return "Cloudflare does not say that the new token works.";
    }

    const problem = await putInGitHub("secret", TOKEN, made.value, repo);

    return problem === undefined ? undefined : hide(`${problem}\n${HALF_DONE}`);
  } catch (error) {
    return error instanceof CloudflareFailure
      ? hide(`The new token could not be verified. ${error.message} ${error.says}`)
      : "The new token could not be handed over.";
  }
};

// Looks once more, because another run can have deleted the new token as an old one. Gives what is wrong.
const checkAgain = async (made: Made, values: Values): Promise<string | undefined> => {
  const isThere = await isActive(made, values).catch((error: Error) => {
    if (!(error instanceof CloudflareFailure)) {
      throw error;
    }

    return error.kind === "outage" ? undefined : false;
  });

  if (isThere === undefined) {
    return "GitHub has the new token, but Cloudflare did not say whether it still works. No old token was deleted. Run this again.";
  }

  return isThere
    ? undefined
    : "Another run of this command deleted the new token. GitHub now holds a dead one, so deploys fail. This run deleted nothing. Run it again, one person at a time.";
};

const removeOld = async (old: ReadonlyArray<string>, values: Values) => {
  const results = await Promise.all(
    old.map(async (id) => ({ id, isGone: await deleteToken(id, values) })),
  );

  return results.flatMap(({ id, isGone }) => (isGone ? [] : [id]));
};

const BY_HAND = "Delete it in the Cloudflare dashboard, under Account API tokens.";

const act = async (io: Io, app: App, values: Values): Promise<Ended> => {
  const plan = await look(app, values);

  io.tell(describePlan(plan, values));

  const refused = await refusal(io);

  if (refused !== undefined) {
    return refused;
  }

  const { name, repo, grants, old } = plan;

  // Before the token, so that a failure here leaves the old one at work.
  const unset = await putInGitHub("variable", ACCOUNT, values[ACCOUNT] ?? "", repo);

  if (unset !== undefined) {
    throw new Stop(`${unset}\nNo token was made.`);
  }

  const made = await make(plan, values);
  const problem = await handOver(made, repo, values);

  if (problem !== undefined) {
    // Before a word to the person, so that nothing comes in between.
    const isGone = await deleteToken(made.id, values);

    io.tell(problem);
    io.tell(
      isGone
        ? "The new token is deleted again."
        : `The new token could not be deleted. Its ID is ${made.id}, and its name is "${name}". ${BY_HAND}`,
    );

    return ended(1);
  }

  const lost = await checkAgain(made, values);

  if (lost !== undefined) {
    io.tell(lost);

    return ended(1);
  }

  const left = await removeOld(old, values);

  if (left.length > 0) {
    io.tell(
      `GitHub has the new token, but an old one could not be deleted: ${left.join(", ")}. ${BY_HAND}`,
    );

    return ended(1);
  }

  io.tell(`GitHub has the new token. Now delete the token in ${TOKEN}: nothing needs it any more.`);

  const result = { id: made.id, name, rights: grants.map((grant) => grant.name) };

  return { exitCode: 0, stdout: `${JSON.stringify(result)}\n` };
};

const describeError = (error: Error): string => {
  if (error instanceof CloudflareFailure) {
    return describeFailure(error);
  }

  return error instanceof Stop
    ? error.message
    : "It broke off. The error itself is not shown, because it can hold a secret.";
};

// Makes the token of the deploy job and hands it to GitHub. Only for a person.
export const runDeployToken = async (io: Io, app: App): Promise<Ended> => {
  const values = valuesFrom(io.env, []);

  const tell = (line: string): void => {
    io.tell(hidden(line, [TOKEN, ...GH_SECRETS], { ...io.env, ...values }));
  };

  if (io.args.some((arg) => arg !== "--yes")) {
    tell("Use: vp run deploy:token [--yes]");

    return ended(2);
  }

  if (isPipeline(io.env)) {
    tell(
      "Only a person runs this, on their own machine. A pipeline must never hold a token that makes tokens.",
    );

    return ended(1);
  }

  return act({ ...io, tell }, app, values).catch((error: Error) => {
    tell(describeError(error));

    return ended(1);
  });
};
