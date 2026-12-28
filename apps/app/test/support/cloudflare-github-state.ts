import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Schema } from "effect";

import { REPO } from "./cloudflare-gh.ts";

export const RULESET_FILE = ".github/rulesets/main.json";

export type Fields = Readonly<Record<string, Schema.Json>>;

export const decodeFields = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

export const WANTED_TEXT = readFileSync(
  join(import.meta.dirname, "../../../..", RULESET_FILE),
  "utf8",
);

export const WANTED = decodeFields(WANTED_TEXT);

interface Policy {
  readonly id: number;
  readonly name: string;
  readonly type: string;
}

// What GitHub holds. A test changes it at will.
export interface Held {
  repo: Fields;
  rulesets: Array<Fields & { readonly id: number }>;
  environment: Fields | undefined;
  policies: Policy[];
  workflow: Fields;
  actions: Fields;
}

const decodeRules = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      type: Schema.String,
      parameters: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
);

const decodeChecks = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      context: Schema.String,
      integration_id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    }),
  ),
);

// A check that any app may report has no ID of an app.
const checksIn = (parameters: Fields): Fields =>
  parameters["required_status_checks"] === undefined
    ? {}
    : {
        required_status_checks: decodeChecks(parameters["required_status_checks"]).map(
          ({ context, integration_id: id = null }) => ({ context, integration_id: id }),
        ),
      };

// As the docs show a ruleset that was made with less: with an ID, defaults and another order.
export const asGithubShows = (body: Fields, id = 7): Fields & { readonly id: number } => {
  const rules = decodeRules(body["rules"]);

  const added = new Map<string, Fields>([
    [
      "pull_request",
      {
        allowed_merge_methods: ["merge", "squash", "rebase"],
        require_extra_approval_for_unattributed_changes: true,
        required_reviewers: [],
      },
    ],
    ["required_status_checks", { do_not_enforce_on_create: false }],
  ]);

  return {
    bypass_actors: [],
    ...body,
    id,
    node_id: "node",
    source_type: "Repository",
    source: REPO,
    current_user_can_bypass: "never",
    created_at: "2026-12-28T00:00:00Z",
    updated_at: "2026-12-28T00:00:00Z",
    _links: { self: { href: "https://api.github.com/x" } },
    rules: rules
      .map(({ type, parameters }) =>
        parameters === undefined
          ? { type }
          : { type, parameters: { ...added.get(type), ...parameters, ...checksIn(parameters) } },
      )
      .toReversed(),
  };
};

// The ruleset of the project, with other parameters in one of its rules.
export const withRule = (type: string, change: Fields) =>
  asGithubShows({
    ...WANTED,
    rules: decodeRules(WANTED["rules"]).map((rule) =>
      rule.type === type ? { type, parameters: { ...rule.parameters, ...change } } : rule,
    ),
  });

const RIGHTS = { default_workflow_permissions: "write", can_approve_pull_request_reviews: true };

const SCANNING_OFF = {
  secret_scanning: { status: "disabled" },
  secret_scanning_push_protection: { status: "disabled" },
};

const NO_BRANCHES = { protected_branches: false, custom_branch_policies: true };

// All as it has to be.
export const setUp = (held: Held): void => {
  held.rulesets = [asGithubShows(WANTED)];
  held.environment = { protection_rules: [], deployment_branch_policy: NO_BRANCHES };
  held.policies = [{ id: 1, name: "main", type: "branch" }];
  held.repo = {
    ...held.repo,
    security_and_analysis: {
      secret_scanning: { status: "enabled" },
      secret_scanning_push_protection: { status: "enabled" },
    },
  };
  held.workflow = { default_workflow_permissions: "read", can_approve_pull_request_reviews: false };
  held.actions = { enabled: true, allowed_actions: "all", sha_pinning_required: true };
};

export const MISSING = { status: 404, body: { message: "Not Found" } };

export type Answer = { readonly status: number; readonly body?: Schema.Json };

// The rules that a PUT of an environment makes. One that the body does not name is gone.
const rulesFrom = (body: Fields): Schema.Json => [
  ...(body["wait_timer"] === undefined
    ? []
    : [{ id: 1, node_id: "n", type: "wait_timer", wait_timer: body["wait_timer"] }]),
  ...(body["reviewers"] === undefined
    ? []
    : [
        {
          id: 2,
          node_id: "n",
          type: "required_reviewers",
          prevent_self_review: body["prevent_self_review"] ?? false,
          reviewers: Schema.decodeUnknownSync(
            Schema.Array(Schema.Struct({ type: Schema.String, id: Schema.Int })),
          )(body["reviewers"]).map(({ type, id }) => ({ type, reviewer: { id, login: "x" } })),
        },
      ]),
  { id: 3, node_id: "n", type: "branch_policy" },
];

const pageOf = <Item>(items: ReadonlyArray<Item>, query: URLSearchParams): ReadonlyArray<Item> => {
  const size = Number(query.get("per_page") ?? 30);
  const page = Number(query.get("page") ?? 1);

  return items.slice((page - 1) * size, page * size);
};

const POLICIES = "/environments/production/deployment-branch-policies";

type Handler = (body: Fields, query: URLSearchParams, id: number) => Answer;

const decodePolicy = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String, type: Schema.String }),
);

export const answersOf = (held: Held) => {
  const isByName = () =>
    JSON.stringify(held.environment?.["deployment_branch_policy"]) === JSON.stringify(NO_BRANCHES);

  const saveRuleset = (body: Fields, id: number): Answer => {
    const before = held.rulesets.find((each) => each.id === id);

    // GitHub does not say what it does with actors that a body leaves out, so this one keeps them.
    const actors = body["bypass_actors"] ?? before?.["bypass_actors"] ?? [];
    const after = asGithubShows({ ...body, bypass_actors: actors }, id);

    held.rulesets = [...held.rulesets.filter((each) => each.id !== id), after];

    return { status: before === undefined ? 201 : 200, body: after };
  };

  return new Map<string, Handler>([
    ["GET ", () => ({ status: 200, body: held.repo })],
    [
      "PATCH ",
      (body) => {
        held.repo = { ...held.repo, ...body };

        return { status: 200, body: held.repo };
      },
    ],
    [
      "GET /rulesets",
      (_body, query) => ({
        status: 200,
        body: pageOf(held.rulesets, query).map(({ id, name = "", source_type: from = "" }) => ({
          id,
          name,
          source_type: from,
        })),
      }),
    ],
    [
      "GET /rulesets/:id",
      (_body, _query, id) => {
        const body = held.rulesets.find((each) => each.id === id);

        return body === undefined ? MISSING : { status: 200, body };
      },
    ],
    ["POST /rulesets", (body) => saveRuleset(body, 7)],
    ["PUT /rulesets/:id", (body, _query, id) => saveRuleset(body, id)],
    [
      "GET /environments/production",
      () => (held.environment === undefined ? MISSING : { status: 200, body: held.environment }),
    ],
    [
      "PUT /environments/production",
      (body) => {
        held.environment = {
          protection_rules: rulesFrom(body),
          deployment_branch_policy: body["deployment_branch_policy"] ?? null,
        };

        return { status: 200, body: held.environment };
      },
    ],
    [
      `GET ${POLICIES}`,
      (_body, query) => ({
        status: 200,
        body: {
          total_count: held.policies.length,
          branch_policies: pageOf(held.policies, query).map(({ id, name, type }) => ({
            id,
            name,
            type,
          })),
        },
      }),
    ],
    [
      `POST ${POLICIES}`,
      (body) => {
        const { name, type } = decodePolicy(body);

        if (!isByName()) {
          return MISSING;
        }

        if (held.policies.some((policy) => policy.name === name && policy.type === type)) {
          return { status: 303 };
        }

        held.policies.push({ id: 900, name, type });

        return { status: 200, body: {} };
      },
    ],
    [
      `DELETE ${POLICIES}/:id`,
      (_body, _query, id) => {
        held.policies = held.policies.filter((policy) => policy.id !== id);

        return { status: 204 };
      },
    ],
    ["GET /actions/permissions/workflow", () => ({ status: 200, body: held.workflow })],
    [
      "PUT /actions/permissions/workflow",
      (body) => {
        held.workflow = body;

        return { status: 204 };
      },
    ],
    ["GET /actions/permissions", () => ({ status: 200, body: held.actions })],
    [
      "PUT /actions/permissions",
      (body) => {
        held.actions = body;

        return { status: 204 };
      },
    ],
  ]);
};

// Nothing is set in it.
export const newRepo = (): Held => ({
  repo: {
    private: false,
    default_branch: "main",
    permissions: { admin: true, push: true, pull: true },
    security_and_analysis: SCANNING_OFF,
  },
  rulesets: [],
  environment: undefined,
  policies: [],
  workflow: RIGHTS,
  actions: {
    enabled: true,
    allowed_actions: "selected",
    selected_actions_url: "https://api.github.com/x/selected-actions",
    sha_pinning_required: false,
  },
});
