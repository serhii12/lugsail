import { readFileSync } from "node:fs";
import { join } from "node:path";

const ACCOUNTS = join(import.meta.dirname, "../../../../docs/accounts.md");

// What the guide says for one database only. A project has one, and then no marks for it.
const textFor = (part: string | undefined): string => {
  const text = readFileSync(ACCOUNTS, "utf8");

  const parts = [...text.matchAll(/^<!-- only: (\S+) -->$([^]*?)^<!-- end -->$/gmu)].flatMap(
    ([, name, inside = ""]) => (name === part ? [inside] : []),
  );

  return parts.length === 0 ? text : parts.join("\n");
};

// The one SQL block of docs/accounts.md that holds all of these texts, with its holes filled in.
export const accountsSql = (
  marks: ReadonlyArray<string>,
  holes: Readonly<Record<string, string>>,
  part?: "postgres" | "d1",
): string => {
  const blocks = [...textFor(part).matchAll(/^```sql\n([^]*?)^```$/gmu)].flatMap(([, sql = ""]) =>
    marks.every((mark) => sql.includes(mark)) ? [sql] : [],
  );

  const [found = ""] = blocks;

  if (blocks.length !== 1) {
    throw new Error(`docs/accounts.md has ${blocks.length} SQL blocks with ${marks.join(", ")}`);
  }

  const filled = Object.entries(holes).reduce(
    (sql, [hole, value]) => sql.replaceAll(hole, value),
    found,
  );

  if (/<[a-zA-Z][^>]*>/u.test(filled)) {
    throw new Error("A hole of this SQL block has no value");
  }

  return filled;
};
