import { Refusal } from "./refusal.ts";

// The form follows the kind of file, because "# end" is a heading in Markdown.
const FORMS: ReadonlyArray<readonly [files: RegExp, start: string, end: string]> = [
  [/\.(?:md|html)$/u, "<!-- ", " -->"],
  [/\.(?:ya?ml|toml|gitignore)$/u, "# ", ""],
  [/\.(?:tsx?|json)$/u, "// ", ""],
  [/\.sql$/u, "-- ", ""],
];

const endsBlank = (text: string): boolean => text === "" || text.endsWith("\n\n");

// One blank line stays where a marker, or a block between two of them, goes.
const append = (text: string, body: string, blank: string): string => {
  const joined = text + (endsBlank(text) ? body.replace(/^\n/u, "") : body);

  return endsBlank(joined) ? joined : joined + blank;
};

// The patterns for one kind of file: a whole block, and any marker line.
const patternsFor = (path: string) => {
  const [, start = "", end = ""] = FORMS.find(([files]) => files.test(path)) ?? [];
  const line = (content: string) => `^[ \\t]*${start}${content}${end}\\n`;

  return start === ""
    ? undefined
    : {
        block: new RegExp(`${line("only: (.+?)")}([\\s\\S]*?)${line("end")}(\\n?)`, "gmu"),
        marker: new RegExp(line("(?:only: .+?|end)"), "mu"),
      };
};

// Keeps the blocks between `only: <part>` and `end` for the kept parts, without the marker lines.
export const keepParts = (
  path: string,
  text: string,
  parts: Readonly<Record<string, boolean>>,
): string => {
  const patterns = patternsFor(path);

  if (patterns === undefined || !patterns.marker.test(text)) {
    return text;
  }

  const { block, marker } = patterns;

  const refuseMarkers = (rest: string, problem: string) => {
    const [found] = marker.exec(rest) ?? [];

    if (found !== undefined) {
      throw new Refusal(`${path}: ${problem}: ${found.trim()}. Fix the template.`);
    }
  };

  let result = "";
  let position = 0;

  for (const found of text.matchAll(block)) {
    const [match, part = "", body = "", blank = ""] = found;

    if (!Object.hasOwn(parts, part)) {
      refuseMarkers(match, `a marker is not one of ${Object.keys(parts).join(", ")}`);
    }

    refuseMarkers(body, "a marker starts inside another block");
    result = append(
      result + text.slice(position, found.index),
      parts[part] === true ? body : "",
      blank,
    );
    position = found.index + match.length;
  }

  result += text.slice(position);
  refuseMarkers(result, "a marker has no partner");

  return result.replace(/\n{2,}$/u, "\n");
};
