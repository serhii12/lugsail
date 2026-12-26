import { Refusal } from "./answers.ts";

// JSON has no comments, so it has no form here.
const FORMS: ReadonlyArray<readonly [files: RegExp, start: string, end: string]> = [
  [/\.(?:md|html)$/u, "<!-- ", " -->"],
  [/\.(?:ya?ml|toml|gitignore)$/u, "# ", ""],
  [/\.tsx?$/u, "// ", ""],
  [/\.sql$/u, "-- ", ""],
];

// Finds what a person meant as a marker, also in a file or a form that has none.
const LOOSE = /only:\s*(?:postgres|d1|template)\b/giu;

// Stands where lines were taken out.
const CUT = "\u{E000}";

// Keeps the blocks between `only: <part>` and `end` for the kept part, without the marker lines.
export const keepPart = (path: string, text: string, kept: string): string => {
  const [, start, end] = FORMS.find(([files]) => files.test(path)) ?? [/(?!)/u, "(?!)", ""];
  const line = (content: string) => `^[ \\t]*${start}${content}${end}\\n`;
  const block = new RegExp(`${line("only: (postgres|d1|template)")}([^]*?)${line("end")}`, "gmu");
  let taken = 0;

  const result = text.replaceAll(block, (_block, part: string, body: string) => {
    taken += 1;

    return part === kept ? CUT + body + CUT : CUT;
  });

  if ((text.match(LOOSE)?.length ?? 0) !== taken || new RegExp(line("end"), "mu").test(result)) {
    throw new Refusal(
      `${path} has a broken marker. \`only: <postgres, d1 or template>\` and \`end\` each need a comment on a line of its own, and no block holds another.`,
    );
  }

  // One blank line stays where lines between two of them went.
  const joined = result.replaceAll(new RegExp(`[\\n${CUT}]*${CUT}[\\n${CUT}]*`, "gu"), (gap) =>
    gap.replaceAll(CUT, "").length > 1 ? "\n\n" : "\n",
  );

  // A file with no marker stays as it is.
  return taken > 0 ? joined.replaceAll(/^\n+|(?<=\n)\n+$/gu, "") : joined;
};
