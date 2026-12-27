import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Option, Schema } from "effect";

import { askCf, type Print } from "../../../hosting/cloudflare/cf.ts";
import type { Values } from "../../../hosting/deploy.ts";
import type { DatabaseDeploy } from "../../cloudflare.ts";
import { idProblems } from "./deploy-checks.ts";

const MADE = "database/d1/cloudflare/made.json";

// The most that one answer of Cloudflare holds.
const MOST = 10_000;

const LOCATION =
  "Cloudflare puts a new D1 database near the place that asks for it, and nobody can give it a jurisdiction later. To choose either one, make it by hand, as step 1 of docs/deploy.md says.";

const Database = Schema.Struct({
  uuid: Schema.String.check(Schema.makeFilter((id) => idProblems(id).length === 0)),
  name: Schema.String,
});

const decodeList = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Database)));

const decodeCreated = Schema.decodeUnknownOption(Schema.fromJsonString(Database));

const decodeFailure = Schema.decodeUnknownOption(Schema.Struct({ stderr: Schema.String }));

// The IDs of the databases with exactly this name. Cloudflare does not say whether its search is exact.
const idsOf = async (name: string, values: Values): Promise<ReadonlyArray<string>> => {
  try {
    const search = ["d1", "list", "--name", name, "--per-page", String(MOST)];
    const found = decodeList(await askCf(values, search));

    if (found.length >= MOST) {
      throw new Error("There can be more of them.");
    }

    return found.flatMap((database) => (database.name === name ? [database.uuid] : []));
  } catch (error) {
    throw new Error(
      `cf could not tell whether the account has a D1 database ${name} already. Give the API token D1 Write, and try again.`,
      { cause: error },
    );
  }
};

// It can hold the data of something else, so only a person can say whose it is.
const alreadyThere = (name: string, ids: ReadonlyArray<string>): string =>
  `The account already has a D1 database ${name}, with the ID ${ids.join(" and ")}. If this is the database of this app, put the ID in ${MADE}. If not, make one with another name by hand, as step 1 of docs/deploy.md says.`;

// The new ID, or undefined when `cf` gave no clear answer. The database can exist even then.
const create = async (name: string, values: Values, print: Print): Promise<string | undefined> => {
  try {
    const made = decodeCreated(await askCf(values, ["d1", "create", "--name", name]));

    return Option.isSome(made) && made.value.name === name ? made.value.uuid : undefined;
  } catch (error) {
    const says = Option.match(decodeFailure(error), {
      onNone: () => "",
      onSome: ({ stderr }) => stderr,
    });

    for (const line of says.split("\n").filter((text) => text.trim() !== "")) {
      print(line);
    }

    return undefined;
  }
};

const afterNoAnswer = async (name: string, values: Values): Promise<string> => {
  const ids = await idsOf(name, values);

  return ids.length === 0
    ? `cf did not make the D1 database ${name}. Give the API token D1 Write, and run the command again.`
    : `cf did not say that it made the database, but it is there now. ${alreadyThere(name, ids)}`;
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

    const id = await create(name, values, print);

    if (id === undefined) {
      throw new Error(await afterNoAnswer(name, values));
    }

    try {
      await writeFile(
        join(import.meta.dirname, "made.json"),
        `${JSON.stringify({ id }, null, 2)}\n`,
      );
    } catch (error) {
      throw new Error(
        `The D1 database ${name} is made, with the ID ${id}, but ${MADE} could not be written. Put the ID in that file and commit it. Then run the command again.`,
        { cause: error },
      );
    }

    return `Made the D1 database ${name}, with the ID ${id}. Commit ${MADE}, which holds the ID now. Then run the command again.`;
  },
};
