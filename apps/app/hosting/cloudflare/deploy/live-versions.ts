import { Schema } from "effect";

import { type CfFailure, tryCf } from "../../../database/cloudflare-make.ts";
import type { Values } from "../../deploy.ts";
import { askCf } from "../cf.ts";
import type { Version, CloudVersions } from "./cloud.ts";

const decodeDeployments = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      // First the one that answers visitors.
      deployments: Schema.Array(
        Schema.Struct({ versions: Schema.Array(Schema.Struct({ version_id: Schema.String })) }),
      ),
    }),
  ),
);

const decodeVersions = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        // Grows with each version.
        number: Schema.optionalKey(Schema.Number),
        annotations: Schema.optionalKey(
          Schema.Struct({ "workers/tag": Schema.optionalKey(Schema.String) }),
        ),
      }),
    ),
  ),
);

type Listed = ReturnType<typeof decodeVersions>;

// Cloudflare does not say which order its list has.
const newestFirst = (versions: Listed): Listed =>
  versions.every(({ number }) => number !== undefined)
    ? versions.toSorted((a, b) => (b.number ?? 0) - (a.number ?? 0))
    : versions;

const join = (deployments: string, versions: string): ReadonlyArray<Version> => {
  const live = new Set(
    decodeDeployments(deployments).deployments[0]?.versions.map((version) => version.version_id),
  );

  const listed = newestFirst(decodeVersions(versions)).map(({ id, annotations }) => ({
    id,
    commit: annotations?.["workers/tag"],
    live: live.has(id),
  }));

  // One that is older than the page still answers.
  const older = [...live].filter((id) => listed.every((version) => version.id !== id));

  return [...listed, ...older.map((id) => ({ id, commit: undefined, live: true }))];
};

type Asked =
  | { readonly ok: true; readonly answer: string }
  // `says` can hold a secret.
  | (CfFailure & { readonly says: string });

const ask = async (running: Promise<string>): Promise<Asked> => {
  const lines: string[] = [];

  const tried = await tryCf(running, (line) => {
    lines.push(line);
  });

  if (tried.ok) {
    return tried;
  }

  // Without an answer of Cloudflare, `cf` itself says what is wrong, or nothing when its time ran out.
  const reasons = tried.errors.map(({ code, message }) => message ?? `Error ${code ?? "unknown"}.`);
  const says = (reasons.length > 0 ? reasons : lines).join(" ");

  return { ...tried, says: says === "" ? "cf gave no answer." : says };
};

const NOT_LISTED = "cf could not list the versions of the Worker.";

const readVersions = async (
  worker: string,
  values: Values,
  cf: string,
): Promise<ReadonlyArray<Version>> => {
  // Undefined when Cloudflare says that there is no such Worker.
  const list = async (what: string, ...more: ReadonlyArray<string>) => {
    const args = ["workers", what, "list", "--worker", worker, ...more];
    const asked = await ask(askCf(values, args, cf));

    if (!asked.ok && asked.status !== 404) {
      throw new Error(`${NOT_LISTED} ${asked.says}`);
    }

    return asked.ok ? asked.answer : undefined;
  };

  const [deployments, versions] = await Promise.all([
    list("deployments"),
    list("versions", "--per-page", "100"),
  ]);

  if (deployments === undefined && versions === undefined) {
    return [];
  }

  if (deployments === undefined || versions === undefined) {
    throw new Error(`${NOT_LISTED} Only one of its two lists knows the Worker.`);
  }

  try {
    return join(deployments, versions);
  } catch (error) {
    throw new Error(`${NOT_LISTED} Its answer could not be read.`, { cause: error });
  }
};

// Cloudflare refuses a version with this code when a secret changed since then.
const SECRETS_CHANGED = 10_220;

// Talks to Cloudflare through the `cf` command at this path.
export const liveVersions = (worker: string, cf: string): CloudVersions => ({
  versions: (values) => readVersions(worker, values, cf),

  putLive: async (id, checks, values) => {
    const versions = JSON.stringify([{ version_id: id, percentage: 100 }]);
    const create = ["workers", "deployments", "create", "--worker", worker];
    const all = ["--strategy", "percentage", "--versions", versions];
    const bypass = checks === "bypassed" ? ["--bypass-deployment-checks"] : [];
    const asked = await ask(askCf(values, [...create, ...all, ...bypass], cf));

    if (asked.ok) {
      return { kind: "live" };
    }

    if (!asked.isRefusal) {
      throw new Error(asked.says);
    }

    // The bypass can skip any other reason too, so one next to it must show.
    const isOnlySecrets =
      asked.errors.length > 0 && asked.errors.every(({ code }) => code === SECRETS_CHANGED);

    return { kind: isOnlySecrets ? "secrets-changed" : "refused", says: asked.says };
  },
});
