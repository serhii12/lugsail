import { Refusal } from "./answers.ts";

// JSON has no comments, so it has no form here.
const FORMS: ReadonlyArray<readonly [files: RegExp, start: string, end: string]> = [
  [/\.(?:md|html|txt)$/u, "<!-- ", " -->"],
  [/\.(?:ya?ml|toml|gitignore)$/u, "# ", ""],
  [/\.tsx?$/u, "// ", ""],
  [/\.sql$/u, "-- ", ""],
];

const PART = "(?:postgres|d1|cloudflare|own-server|template)";

// Finds what a person meant as a marker, also in a file or a form that has none.
const LOOSE = new RegExp(`only:\\s*${PART}\\b`, "giu");

// Stands where lines were taken out.
const CUT = "\u{E000}";

// Keeps the blocks between `only: <part>` and `end` for the kept parts, without the marker lines. A
// block for more than one part, as in `only: cloudflare, postgres`, stays only when all are kept.
export const keepParts = (path: string, text: string, kept: ReadonlyArray<string>): string => {
  const [, start, end] = FORMS.find(([files]) => files.test(path)) ?? [/(?!)/u, "(?!)", ""];
  const line = (content: string) => `^[ \\t]*${start}${content}${end}\\n`;
  const block = new RegExp(`${line(`only: (${PART}(?:, ${PART})*)`)}([^]*?)${line("end")}`, "gmu");
  let taken = 0;

  const result = text.replaceAll(block, (_block, parts: string, body: string) => {
    taken += 1;

    return parts.split(", ").every((part) => kept.includes(part)) ? CUT + body + CUT : CUT;
  });

  if ((text.match(LOOSE)?.length ?? 0) !== taken || new RegExp(line("end"), "mu").test(result)) {
    throw new Refusal(
      `${path} has a broken marker. \`only: <postgres, d1, cloudflare, own-server or template>\` and \`end\` each need a comment on a line of its own, and no block holds another.`,
    );
  }

  // One blank line stays where lines between two of them went.
  const joined = result.replaceAll(new RegExp(`[\\n${CUT}]*${CUT}[\\n${CUT}]*`, "gu"), (gap) =>
    gap.replaceAll(CUT, "").length > 1 ? "\n\n" : "\n",
  );

  // A file with no marker stays as it is.
  return taken > 0 ? joined.replaceAll(/^\n+|(?<=\n)\n+$/gu, "") : joined;
};
