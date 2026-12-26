import { parseArgs } from "node:util";

import { Refusal } from "./refusal.ts";

export type Database = "postgres" | "d1";

export type Host = "planetscale" | "supabase" | "neon" | "other" | "later";

export interface Answers {
  readonly name: string;
  readonly database: Database;
  // Changes the printed next steps only.
  readonly host: Host;
}

export type Ask = (question: string) => Promise<string>;

export const USAGE = `Usage: node scripts/init.ts [name] [options]

  --db postgres|d1   The database to keep
  --host <host>      planetscale, supabase, neon, other or later. Postgres only
  --yes              Ask nothing, and write
  --dry-run          Show the plan and change nothing

In a terminal and without --yes, it asks for what you leave out.`;

const HOSTS: ReadonlyArray<Host> = ["planetscale", "supabase", "neon", "other", "later"];

// Postgres cuts names at 63 characters, and the longest one adds 22 to this.
const MAX_NAME = 40;

// The name stands alone in YAML, and becomes an identifier in other tools.
const RESERVED = new Set(
  `true false null yes no on off y n undefined nan await break case catch class const continue
  debugger default delete do else enum export extends finally for function if implements import in
  instanceof interface let new package private protected public return static super switch this
  throw try typeof var void while with yield`.split(/\s+/u),
);

const parseName = (text: string): string => {
  const refuse = (reason: string) => new Refusal(`"${text}" cannot be the name. ${reason}`);

  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(text)) {
    throw refuse(
      "Use small letters, digits and single dashes, and start with a letter. Example: acme-notes",
    );
  }

  if (text.length > MAX_NAME) {
    throw refuse(`It has ${text.length} characters, and the limit is ${MAX_NAME}.`);
  }

  if (RESERVED.has(text)) {
    throw refuse("It is a reserved word in YAML or JavaScript.");
  }

  if (/^pg(?:-|$)/u.test(text)) {
    throw refuse("Postgres keeps role names with pg_ for itself.");
  }

  if (text.includes("lugsail")) {
    throw refuse("It holds the name of the template.");
  }

  return text;
};

const oneOf =
  <A extends string>(options: ReadonlyArray<A>) =>
  (text: string): A => {
    const found = options.find((option) => option === text.toLowerCase());

    if (found === undefined) {
      throw new Refusal(`"${text}" is not an option. Pick one of: ${options.join(", ")}`);
    }

    return found;
  };

const parseDatabase = oneOf<Database>(["postgres", "d1"]);
const parseHost = oneOf(HOSTS);

export const readFlags = (args: ReadonlyArray<string>) => {
  try {
    const { positionals, values } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        db: { type: "string" },
        host: { type: "string" },
        yes: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
    });

    const [name, ...more] = positionals;

    if (more.length > 0) {
      throw new Refusal(`Give one name, not ${positionals.length}: ${positionals.join(" ")}`);
    }

    // Read before the first question, so a wrong flag is refused at once.
    return {
      name: name === undefined ? undefined : parseName(name),
      database: values.db === undefined ? undefined : parseDatabase(values.db),
      host: values.host === undefined ? undefined : parseHost(values.host),
      yes: values.yes,
      dryRun: values["dry-run"],
      help: values.help,
    };
  } catch (error) {
    // parseArgs throws a TypeError for a flag that it does not know.
    throw error instanceof TypeError ? new Refusal(`${error.message}\n\n${USAGE}`) : error;
  }
};

const askUntilValid = async <A>(
  ask: Ask,
  question: string,
  parse: (text: string) => A,
): Promise<A> => {
  const typed = (await ask(question)).trim();

  try {
    return parse(typed);
  } catch (error) {
    if (!(error instanceof Refusal)) {
      throw error;
    }

    console.log(error.message);

    return askUntilValid(ask, question, parse);
  }
};

// With no `ask`, a missing name or database is refused, and a missing host means later.
export const readAnswers = async (
  flags: ReturnType<typeof readFlags>,
  ask: Ask | undefined,
): Promise<Answers> => {
  const answer = <A>(flag: string, question: string, parse: (text: string) => A): Promise<A> => {
    if (ask === undefined) {
      throw new Refusal(`Missing ${flag}. Nobody can be asked, so give it as a flag.\n\n${USAGE}`);
    }

    return askUntilValid(ask, question, parse);
  };

  const name =
    flags.name ?? (await answer("<name>", "App name, for example acme-notes: ", parseName));

  const database =
    flags.database ??
    (await answer("--db", "Database, postgres or d1 [postgres]: ", (text) =>
      parseDatabase(text || "postgres"),
    ));

  if (database === "d1" && flags.host !== undefined) {
    throw new Refusal("--host goes with --db postgres only.");
  }

  if (database === "d1" || ask === undefined) {
    return { name, database, host: flags.host ?? "later" };
  }

  const question = `Postgres host, ${HOSTS.join(", ")} [later]: `;

  const host =
    flags.host ?? (await answer("--host", question, (text) => parseHost(text || "later")));

  return { name, database, host };
};
