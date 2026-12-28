import { Schema } from "effect";

import { askGitHub, inOrder, readPages, readReply } from "./deploy-github-api.ts";
import { BRANCH, checkMaySee, orStop, SET, type Setting } from "./deploy-github-setting.ts";
import { ENVIRONMENT } from "./github.ts";
import { Stop } from "./stop.ts";

const NAME = `the environment ${ENVIRONMENT}`;

const Environment = Schema.Struct({
  protection_rules: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        wait_timer: Schema.optionalKey(Schema.Int),
        prevent_self_review: Schema.optionalKey(Schema.Boolean),
        reviewers: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              type: Schema.Literals(["User", "Team"]),
              reviewer: Schema.Struct({ id: Schema.Int }),
            }),
          ),
        ),
      }),
    ),
  ),
  deployment_branch_policy: Schema.NullOr(
    Schema.Struct({
      protected_branches: Schema.Boolean,
      custom_branch_policies: Schema.Boolean,
    }),
  ),
});

type Environment = typeof Environment.Type;

const decodeEnvironment = Schema.decodeUnknownOption(Schema.fromJsonString(Environment));

const decodePolicies = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      branch_policies: Schema.Array(
        Schema.Struct({
          id: Schema.Int,
          name: Schema.String,
          type: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);

interface Policy {
  readonly id: number;
  readonly name: string;
  readonly type?: string;
}

const isMain = ({ name, type = "branch" }: Policy): boolean => name === BRANCH && type === "branch";

const readPolicies = (at: string): Promise<ReadonlyArray<Policy>> =>
  readPages(async (query) => {
    const reply = await askGitHub("GET", `${at}/deployment-branch-policies?${query}`);

    return readReply(reply, decodePolicies, `the branches of ${NAME}`).branch_policies;
  });

// A PUT clears each of these that it does not name.
type Kept = {
  wait_timer?: number;
  prevent_self_review?: boolean;
  reviewers?: ReadonlyArray<{ readonly type: "User" | "Team"; readonly id: number }>;
};

// What a person added. One rule holds the timer, and another one the reviewers.
const keptOf = (live: Environment | undefined): Kept => {
  const kept: Kept = {};

  for (const rule of live?.protection_rules ?? []) {
    if (rule.wait_timer !== undefined) {
      kept.wait_timer = rule.wait_timer;
    }

    if (rule.prevent_self_review !== undefined) {
      kept.prevent_self_review = rule.prevent_self_review;
    }

    if (rule.reviewers !== undefined) {
      kept.reviewers = rule.reviewers.map(({ type, reviewer }) => ({ type, id: reviewer.id }));
    }
  }

  return kept;
};

const addMain = async (at: string): Promise<void> => {
  const reply = await askGitHub("POST", `${at}/deployment-branch-policies`, {
    name: BRANCH,
    type: "branch",
  });

  // 303 is its word for "there already".
  if (reply.status !== 303) {
    orStop(reply, `the branch ${BRANCH} of ${NAME}`);
  }
};

const readEnvironment = async (at: string): Promise<Environment | undefined> => {
  const reply = await askGitHub("GET", at);

  checkMaySee(reply, [403]);

  // A new repo has none yet.
  return reply.status === 404 ? undefined : readReply(reply, decodeEnvironment, NAME);
};

const describeKept = (kept: Kept): ReadonlyArray<string> => [
  ...((kept.wait_timer ?? 0) === 0 ? [] : [`the wait timer of ${kept.wait_timer} minutes`]),
  ...(kept.prevent_self_review === true ? ["the ban on approving your own deploy"] : []),
  ...(kept.reviewers ?? []).map(({ type, id }) => `the reviewer ${type} ${id}`),
];

// Right after the PUT, because no later run can know what was there before.
const checkKept = async (at: string, before: Kept): Promise<void> => {
  const wanted = describeKept(before);

  if (wanted.length === 0) {
    return;
  }

  const live = describeKept(keptOf(await readEnvironment(at).catch(() => undefined)));
  const lost = wanted.filter((each) => !live.includes(each));

  if (lost.length > 0) {
    throw new Stop(
      `${NAME} is still not right: GitHub no longer shows ${lost.join(", ")}. Look at it on GitHub, under Settings > Environments, and add there what is gone. Another run cannot do that.`,
    );
  }
};

// The environment of the deploy job, for no branch but `main`.
export const environmentSetting = async (path: string): Promise<Setting> => {
  const at = `${path}/environments/${ENVIRONMENT}`;
  const live = await readEnvironment(at);
  const isByName = live?.deployment_branch_policy?.custom_branch_policies === true;
  const policies = isByName ? await readPolicies(at) : [];
  const others = policies.filter((policy) => !isMain(policy));
  const hasMain = policies.some(isMain);

  return {
    name: NAME,
    changes: [
      ...(live === undefined ? ["it will be made"] : []),
      ...(isByName ? [] : ["only the branches that it names will be able to use it"]),
      ...(hasMain ? [] : [`the branch ${BRANCH} will be added`]),
      ...others.map(({ name, type = "branch" }) => `the ${type} ${name} will be deleted`),
    ],
    write: async () => {
      if (!isByName) {
        const kept = keptOf(live);

        const body = {
          ...kept,
          deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
        };

        orStop(await askGitHub("PUT", at, body), NAME);
        await checkKept(at, kept);
      }

      // Before the others go, so that `main` can always deploy.
      if (!hasMain) {
        await addMain(at);
      }

      await inOrder(others, async ({ id, name }) => {
        const reply = await askGitHub("DELETE", `${at}/deployment-branch-policies/${id}`);

        orStop(reply, `${NAME}: ${name} is still there`);
      });

      return SET;
    },
  };
};
