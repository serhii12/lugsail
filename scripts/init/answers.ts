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

export interface Flags {
  readonly given: ReadonlyMap<string, string>;
  readonly yes: boolean;
  readonly dryRun: boolean;
  readonly help: boolean;
}

export type Ask = (question: string) => Promise<string>;

export const USAGE = `Usage: node scripts/init.ts [name] [options]

  --db postgres|d1   The database to keep
  --host <host>      planetscale, supabase, neon, other or later. Postgres only
  --yes              Write without asking first
  --dry-run          Show the plan and change nothing

In a terminal, it asks for what you leave out.`;

const DATABASES: ReadonlyArray<Database> = ["postgres", "d1"];
const HOSTS: ReadonlyArray<Host> = ["planetscale", "supabase", "neon", "other", "later"];

// Postgres cuts names at 63 characters, and the longest one adds 22 to this.
const MAX_NAME = 40;

const parseName = (text: string): string => {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(text)) {
    throw new Refusal(
      `"${text}" cannot be the name. Use small letters, digits and single dashes, and start with a letter. Example: acme-notes`,
    );
  }

  if (text.length > MAX_NAME) {
    throw new Refusal(`The name has ${text.length} characters. The limit is ${MAX_NAME}.`);
  }

  if (/^pg(?:-|$)/u.test(text)) {
    throw new Refusal(
      `"${text}" cannot be the name. Postgres keeps role names with pg_ for itself.`,
    );
  }

  if (/lugsail/u.test(text)) {
    throw new Refusal(`"${text}" cannot be the name. It holds the name of the template.`);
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

interface Question<A> {
  // As a person types it, for the message when nobody can be asked.
  readonly flag: string;
  readonly text: string;
  readonly preset?: string;
  readonly parse: (text: string) => A;
}

const NAME: Question<string> = {
  flag: "<name>",
  text: "App name, for example acme-notes: ",
  parse: parseName,
};

const DATABASE: Question<Database> = {
  flag: "--db",
  text: "Database, postgres or d1 [postgres]: ",
  preset: "postgres",
  parse: oneOf(DATABASES),
};

const HOST: Question<Host> = {
  flag: "--host",
  text: `Postgres host, ${HOSTS.join(", ")} [later]: `,
  preset: "later",
  parse: oneOf(HOSTS),
};

export const readFlags = (args: ReadonlyArray<string>): Flags => {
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

    if (positionals.length > 1) {
      throw new Refusal(`Give one name, not ${positionals.length}: ${positionals.join(" ")}`);
    }

    const given = [
      [NAME.flag, positionals[0]],
      [DATABASE.flag, values.db],
      [HOST.flag, values.host],
    ] as const;

    return {
      given: new Map(
        given.flatMap(([flag, value]) => (value === undefined ? [] : [[flag, value]])),
      ),
      yes: values.yes,
      dryRun: values["dry-run"],
      help: values.help,
    };
  } catch (error) {
    // parseArgs throws a TypeError for a flag that it does not know.
    throw error instanceof TypeError ? new Refusal(`${error.message}\n\n${USAGE}`) : error;
  }
};

const askUntilValid = async <A>(question: Question<A>, ask: Ask): Promise<A> => {
  const typed = (await ask(question.text)).trim();

  try {
    return question.parse(typed === "" ? (question.preset ?? "") : typed);
  } catch (error) {
    if (!(error instanceof Refusal)) {
      throw error;
    }

    console.log(error.message);

    return askUntilValid(question, ask);
  }
};

const answer = <A>(question: Question<A>, flags: Flags, ask: Ask | undefined): A | Promise<A> => {
  const given = flags.given.get(question.flag);

  if (given !== undefined) {
    return question.parse(given);
  }

  if (ask === undefined) {
    throw new Refusal(
      `Missing ${question.flag}. With no terminal, every answer is a flag.\n\n${USAGE}`,
    );
  }

  return askUntilValid(question, ask);
};

// With no `ask`, a missing answer is refused.
export const readAnswers = async (flags: Flags, ask: Ask | undefined): Promise<Answers> => {
  // Bad flags are refused before the first question.
  for (const question of [NAME, DATABASE, HOST]) {
    const given = flags.given.get(question.flag);

    if (given !== undefined) {
      question.parse(given);
    }
  }

  const name = await answer(NAME, flags, ask);
  const database = await answer(DATABASE, flags, ask);

  if (database === "d1") {
    if (flags.given.has(HOST.flag)) {
      throw new Refusal("--host goes with --db postgres only.");
    }

    return { name, database, host: "later" };
  }

  const host =
    ask === undefined && !flags.given.has(HOST.flag) ? "later" : await answer(HOST, flags, ask);

  return { name, database, host };
};
