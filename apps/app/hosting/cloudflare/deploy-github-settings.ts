import { Schema } from "effect";

import { askGitHub, readPages, readReply, type Reply } from "./deploy-github-api.ts";
import { environmentSetting } from "./deploy-github-environment.ts";
import { compareRulesets, decodeRuleset, type Wanted } from "./deploy-github-ruleset.ts";
import {
  BRANCH,
  checkMaySee,
  orStop,
  type Outcome,
  SET,
  type Setting,
} from "./deploy-github-setting.ts";
import { Stop } from "./stop.ts";

const decodeRepo = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      private: Schema.Boolean,
      default_branch: Schema.String,
      permissions: Schema.optionalKey(Schema.Struct({ admin: Schema.Boolean })),
      security_and_analysis: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            secret_scanning: Schema.optionalKey(Schema.Struct({ status: Schema.String })),
            secret_scanning_push_protection: Schema.optionalKey(
              Schema.Struct({ status: Schema.String }),
            ),
          }),
        ),
      ),
    }),
  ),
);

const readRepo = async (name: string) => {
  const path = `repos/${name}`;
  const repo = readReply(await askGitHub("GET", path), decodeRepo, "the repo");

  if (repo.permissions?.admin !== true) {
    throw new Stop(
      "Your gh login is not an admin of this repo. Ask an admin to run this, or to make you one.",
    );
  }

  if (repo.default_branch !== BRANCH) {
    throw new Stop(
      `The default branch is ${repo.default_branch}. It must be ${BRANCH}, because the deploys come from there.`,
    );
  }

  return { ...repo, path };
};

type Repo = Awaited<ReturnType<typeof readRepo>>;

const decodeRulesets = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.Int,
        name: Schema.String,
        source_type: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
);

const rulesetSetting = async (
  { path, private: isPrivate }: Repo,
  { ruleset, body }: Wanted,
): Promise<Setting> => {
  const name = `the ruleset ${ruleset.name}`;

  const all = await readPages(async (query) => {
    const reply = await askGitHub("GET", `${path}/rulesets?includes_parents=false&${query}`);

    if (isPrivate && (reply.status === 403 || reply.status === 404)) {
      throw new Stop(
        `GitHub shows no rulesets for this private repo. GitHub Free has no rulesets and no environments there. Take GitHub Pro or Team, or make the repo public. ${reply.says}`,
      );
    }

    return readReply(reply, decodeRulesets, "the rulesets");
  });

  const ours = all.find((each) => each.source_type === "Repository" && each.name === ruleset.name);

  const at = `${path}/rulesets/${ours?.id ?? ""}`;

  const live =
    ours === undefined
      ? undefined
      : readReply(
          await askGitHub("GET", at),
          decodeRuleset,
          `all of ${name}, with who may bypass it`,
        );

  return {
    name,
    changes: compareRulesets(ruleset, live),
    write: async () => {
      orStop(
        live === undefined
          ? await askGitHub("POST", `${path}/rulesets`, body)
          : await askGitHub("PUT", at, body),
        name,
      );

      return SET;
    },
  };
};

const ON = { status: "enabled" };

const scanningSetting = (repo: Repo): Setting => {
  const name = "secret scanning and push protection";
  const live = repo.security_and_analysis;

  const isOn =
    live?.secret_scanning?.status === ON.status &&
    live.secret_scanning_push_protection?.status === ON.status;

  return {
    name,
    changes: isOn
      ? []
      : [
          `both will be on${repo.private ? ", if the repo has GitHub Secret Protection, which is a paid product on a private repo" : ""}`,
        ],
    write: async () => {
      const reply = await askGitHub("PATCH", repo.path, {
        security_and_analysis: { secret_scanning: ON, secret_scanning_push_protection: ON },
      });

      if (repo.private && reply.status === 422) {
        return {
          kind: "impossible",
          says: `Note: ${name} are not on. On a private repo they need GitHub Secret Protection, which only an organisation can buy. ${reply.says}`,
        };
      }

      orStop(reply, name);

      return SET;
    },
  };
};

const alertsSetting = async (path: string): Promise<Setting> => {
  const name = "Dependabot alerts";
  const at = `${path}/vulnerability-alerts`;
  const live = await askGitHub("GET", at);

  checkMaySee(live, [403]);

  // GitHub answers 404 when they are off. Only an admin gets this far, so it hides nothing.
  if (!live.ok && live.status !== 404) {
    throw new Stop(`GitHub did not show ${name}. ${live.says}`);
  }

  return {
    name,
    changes: live.ok ? [] : ["they will be on, with the dependency graph"],
    write: async () => {
      orStop(await askGitHub("PUT", at), name);

      return SET;
    },
  };
};

// The owning organisation can lock it.
const writeLockable = async (
  name: string,
  reply: Reply,
  isRight: () => Promise<boolean>,
): Promise<Outcome> => {
  if (reply.status === 409) {
    return (await isRight())
      ? { kind: "kept", says: `Note: the organisation locks ${name}, and it is right already.` }
      : {
          kind: "locked",
          says: `The organisation locks ${name}, and it is not right. An owner of the organisation has to change it. ${reply.says}`,
        };
  }

  orStop(reply, name);

  return SET;
};

const decodeRights = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      default_workflow_permissions: Schema.String,
      can_approve_pull_request_reviews: Schema.Boolean,
    }),
  ),
);

const tokenRightsSetting = async (path: string): Promise<Setting> => {
  const name = "the rights of GITHUB_TOKEN";
  const at = `${path}/actions/permissions/workflow`;

  const readChanges = async (): Promise<ReadonlyArray<string>> => {
    const reply = await askGitHub("GET", at);

    checkMaySee(reply, [403, 404]);

    const live = readReply(reply, decodeRights, name);

    return [
      ...(live.default_workflow_permissions === "read" ? [] : ["it will only read by default"]),
      ...(live.can_approve_pull_request_reviews
        ? ["Actions will not be able to approve pull requests"]
        : []),
    ];
  };

  return {
    name,
    changes: await readChanges(),
    write: async () =>
      writeLockable(
        name,
        await askGitHub("PUT", at, {
          default_workflow_permissions: "read",
          can_approve_pull_request_reviews: false,
        }),
        async () => (await readChanges()).length === 0,
      ),
  };
};

const decodeActions = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      enabled: Schema.Boolean,
      allowed_actions: Schema.optionalKey(Schema.String),
      sha_pinning_required: Schema.optionalKey(Schema.Boolean),
    }),
  ),
);

const pinningSetting = async (path: string): Promise<Setting> => {
  const name = "the pinning of actions";
  const at = `${path}/actions/permissions`;
  const read = async () => readReply(await askGitHub("GET", at), decodeActions, name);

  const compare = (live: Awaited<ReturnType<typeof read>>): ReadonlyArray<string> => [
    ...(live.enabled ? [] : ["GitHub Actions is off, and will be on"]),
    ...(live.sha_pinning_required === true
      ? []
      : ["each action will need a full commit SHA, or its workflow fails"]),
  ];

  const live = await read();

  return {
    name,
    changes: compare(live),
    write: async () =>
      writeLockable(
        name,
        await askGitHub("PUT", at, { ...live, enabled: true, sha_pinning_required: true }),
        async () => compare(await read()).length === 0,
      ),
  };
};

// Writes nothing by itself. Throws a Stop when the login or the repo cannot do this.
export const lookAtSettings = async (
  repo: string,
  wanted: Wanted,
): Promise<ReadonlyArray<Setting>> => {
  const found = await readRepo(repo);
  // Before the rest, because only a login with the right sees it.
  const tokenRights = await tokenRightsSetting(found.path);

  return [
    await rulesetSetting(found, wanted),
    await environmentSetting(found.path),
    scanningSetting(found),
    await alertsSetting(found.path),
    tokenRights,
    await pinningSetting(found.path),
  ];
};
