import { parseArgs } from "node:util";

// The person can fix this. The message is all they see.
export class Refusal extends Error {}

export type Database = (typeof DATABASES)[number];

export type Host = (typeof RUNS_ON)[number];

export type Ask = (question: string) => Promise<string>;

export type Answers = Awaited<ReturnType<typeof readAnswers>>;

export const USAGE = `Usage: node scripts/init.ts [name] [options]

  --on <host>        cloudflare or own-server: where the app runs. Default: cloudflare
  --db postgres|d1   The database to keep. Your own server runs Postgres
  --host <host>      Where Postgres is, for Cloudflare: planetscale, supabase, neon, other or later
  --to <folder>      A new or empty folder for the project. Default: ../<name>
  --yes              Ask nothing, and write
  --dry-run          Show what it would write, and write nothing
In a terminal and without --yes, it asks for what you leave out.`;

const RUNS_ON = ["cloudflare", "own-server"] as const;
const DATABASES = ["postgres", "d1"] as const;
const HOSTS = ["planetscale", "supabase", "neon", "other", "later"] as const;

const RESERVED =
  /^(?:true|false|null|yes|no|on|off|y|n|undefined|nan|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|finally|for|function|if|implements|import|in|instanceof|interface|let|new|package|private|protected|public|return|static|super|switch|this|throw|try|typeof|var|void|while|with|yield)$/u;

const NAME_RULES: ReadonlyArray<readonly [bad: RegExp, reason: string]> = [
  [/^(?![a-z][a-z0-9]*(?:-[a-z0-9]+)*$)/u, "Use small letters, digits and single dashes inside."],
  // Postgres cuts names at 63 characters, and the longest one adds 22 to this.
  [/^.{41}/u, "The limit is 40 characters."],
  [RESERVED, "It is a reserved word in YAML or JavaScript."],
  [/^pg(?:-|$)/u, "Postgres keeps role names with pg_ for itself."],
  [/lugsail/u, "It holds the name of the template."],
];

const parseName = (text: string): string => {
  const [, reason] = NAME_RULES.find(([bad]) => bad.test(text)) ?? [];

  if (reason !== undefined) {
    throw new Refusal(`"${text}" cannot be the name. ${reason}`);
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

export const readFlags = (args: ReadonlyArray<string>) => {
  const text = { type: "string" } as const;
  const yesNo = { type: "boolean", default: false } as const;

  const options = {
    on: text,
    db: text,
    host: text,
    to: text,
    yes: yesNo,
    "dry-run": yesNo,
    help: yesNo,
  };

  const { positionals, values } = parseArgs({ args: [...args], allowPositionals: true, options });

  if (positionals.length > 1) {
    throw new Refusal(`Give one name, not ${positionals.length}: ${positionals.join(" ")}`);
  }

  return { ...values, name: positionals[0] };
};

type Flags = ReturnType<typeof readFlags>;

const refuseMismatch = ({ db, host }: Flags, on: Host): void => {
  if (on === "cloudflare") {
    return;
  }

  if (db !== undefined && oneOf(DATABASES)(db) === "d1") {
    throw new Refusal(
      "--db d1 goes with --on cloudflare only, because D1 is a part of Cloudflare. Your own server runs Postgres: use --db postgres, or leave it out.",
    );
  }

  if (host !== undefined) {
    throw new Refusal("--host goes with --on cloudflare only. Your own server runs its Postgres.");
  }
};

// Takes what a flag gave, or asks until the answer is right.
const readerWith = (ask?: Ask) => {
  const read = async <A>(
    given: string | undefined,
    question: string,
    parse: (text: string) => A,
  ): Promise<A> => {
    if (given !== undefined) {
      return parse(given);
    } else if (ask === undefined) {
      throw new Refusal(`No answer to "${question}", and nobody to ask. Use a flag.\n\n${USAGE}`);
    }

    const typed = (await ask(`${question}: `)).trim() || /\[(.*)\]$/u.exec(question)?.[1];

    try {
      return parse(typed ?? "");
    } catch (error) {
      console.log(Object(error).message);

      return read(given, question, parse);
    }
  };

  return read;
};

// With no `ask`, a missing name or database is refused, and the rest gets its default.
export const readAnswers = async (flags: Flags, ask?: Ask) => {
  const read = readerWith(ask);

  // Where the default is taken when nobody can be asked.
  const orDefault = (given: string | undefined, normal: string) =>
    given ?? (ask === undefined ? normal : undefined);

  const name = await read(flags.name, "App name, for example acme-notes", parseName);

  const on = await read(
    orDefault(flags.on, "cloudflare"),
    "Where it runs: cloudflare or own-server [cloudflare]",
    oneOf(RUNS_ON),
  );

  refuseMismatch(flags, on);

  const database = await read(
    on === "own-server" ? "postgres" : flags.db,
    "Database: postgres or d1 [postgres]",
    oneOf(DATABASES),
  );

  const needsHost = on === "cloudflare" && database === "postgres";

  if (!needsHost && flags.host !== undefined) {
    throw new Refusal("--host goes with --db postgres only.");
  }

  const host = await read(
    needsHost ? orDefault(flags.host, "later") : "later",
    `Postgres host: ${HOSTS.join(", ")} [later]`,
    oneOf(HOSTS),
  );

  const to = flags.to ?? (await ask?.(`Folder [../${name}]: `))?.trim();

  return { name, on, database, host, to: to === "" ? undefined : to };
};
