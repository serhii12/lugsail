import { Option, Schema } from "effect";

import { askCf, type Print } from "../../../hosting/cloudflare/cf.ts";
import type { Values } from "../../../hosting/deploy.ts";
import { saveMade, tryCf } from "../../cloudflare-make.ts";
import type { DatabaseDeploy } from "../../cloudflare.ts";
import { DatabaseId } from "./deploy-checks.ts";

const MADE = "database/d1/cloudflare/made.json";

// The most that one answer of Cloudflare holds.
const MOST = 10_000;

const LOCATION =
  "Cloudflare puts a new D1 database near the place that asks for it, and nobody can give it a jurisdiction later. To choose either one, make it by hand, as step 1 of docs/deploy.md says.";

const Database = Schema.Struct({ uuid: DatabaseId, name: Schema.String });

const decodeList = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Database)));

const decodeCreated = Schema.decodeUnknownOption(Schema.fromJsonString(Database));

// The IDs of the databases with exactly this name. Cloudflare does not say whether its search is exact.
const idsOf = async (name: string, values: Values): Promise<ReadonlyArray<string>> => {
  const search = ["d1", "list", "--name", name, "--per-page", String(MOST)];

  const found = await askCf(values, search)
    .then(decodeList)
    .catch(() => undefined);

  // A full answer can leave some out.
  if (found === undefined || found.length >= MOST) {
    throw new Error(
      `cf could not tell whether the account has a D1 database ${name} already. Give the API token D1 Write, and try again.`,
    );
  }

  return found.flatMap((database) => (database.name === name ? [database.uuid] : []));
};

// It can hold the data of something else, so only a person can say whose it is.
const alreadyThere = (name: string, ids: ReadonlyArray<string>): string =>
  `The account already has a D1 database ${name}, with the ID ${ids.join(" and ")}. If this is the database of this app, put the ID in ${MADE}. If not, make one with another name by hand, as step 1 of docs/deploy.md says.`;

type Created =
  | { readonly kind: "made"; readonly id: string }
  | { readonly kind: "refused" }
  // The database can be there.
  | { readonly kind: "unknown" };

const create = async (name: string, values: Values, print: Print): Promise<Created> => {
  const tried = await tryCf(askCf(values, ["d1", "create", "--name", name]), print);

  if (!tried.ok) {
    return { kind: tried.isRefusal ? "refused" : "unknown" };
  }

  const made = decodeCreated(tried.answer);

  return Option.isSome(made) && made.value.name === name
    ? { kind: "made", id: made.value.uuid }
    : { kind: "unknown" };
};

const afterNoId = async (
  name: string,
  values: Values,
  kind: "refused" | "unknown",
): Promise<string> => {
  const ids = await idsOf(name, values).catch(() => []);

  if (ids.length > 0) {
    return `cf did not say that it made the database, but it is there now. ${alreadyThere(name, ids)}`;
  }

  return kind === "refused"
    ? `cf did not make the D1 database ${name}. Give the API token D1 Write, and run the command again.`
    : `The D1 database ${name} may be made, and nobody can tell. Before you run the command again, look at the account: in apps/app, vp exec cf d1 list.`;
};

export const maker: NonNullable<DatabaseDeploy["maker"]> = {
  look: async (name, values) => {
    const ids = await idsOf(name, values);

    return ids.length === 0
      ? { problems: [], notes: [LOCATION] }
      : { problems: [alreadyThere(name, ids)], notes: [] };
  },

  make: async (name, values, print) => {
    // Again, right before: the checks after the first look take a while.
    const ids = await idsOf(name, values);

    if (ids.length > 0) {
      throw new Error(alreadyThere(name, ids));
    }

    const created = await create(name, values, print);

    if (created.kind !== "made") {
      throw new Error(await afterNoId(name, values, created.kind));
    }

    const { id } = created;

    // First on the screen, because the save can break off.
    print(`The new D1 database ${name} has the ID ${id}.`);

    try {
      await saveMade(import.meta.dirname, id);
    } catch (error) {
      throw new Error(
        `The D1 database ${name} is made, with the ID ${id}, but ${MADE} could not be written. Put the ID in that file and commit it. Then run the command again.`,
        { cause: error },
      );
    }

    return `Made the D1 database ${name}, with the ID ${id}. Commit ${MADE}, which holds the ID now. Then run the command again.`;
  },
};
