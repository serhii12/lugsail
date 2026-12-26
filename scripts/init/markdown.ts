type Test = (text: string) => boolean;

const HEADING = /^(#+) (.*)$/u;
const FENCE = /^\s*(?:```|~~~)/u;
const ITEM = /^\s*(?:[-*]|\d+\.) /u;
const NUMBER = /^\d+(?=\. )/u;

const levelOf = (line: string): number => HEADING.exec(line)?.[1]?.length ?? 0;

// Marks the lines of code blocks, where a # starts a comment and not a heading.
const codeLines = (lines: ReadonlyArray<string>): ReadonlyArray<boolean> => {
  let open = false;

  return lines.map((line) => {
    const inside = open;

    if (FENCE.test(line)) {
      open = !open;
    }

    return inside || open;
  });
};

// Removes each section whose heading matches, with the sections below it.
export const withoutSections = (text: string, matches: Test): string => {
  const lines = text.split("\n");
  const code = codeLines(lines);
  let removing = 0;

  const kept = lines.filter((line, index) => {
    const level = code[index] ? 0 : levelOf(line);

    if (level > 0 && (removing === 0 || level <= removing)) {
      removing = matches(line) ? level : 0;
    }

    return removing === 0;
  });

  return `${kept.join("\n").trimEnd()}\n`;
};

const startsUnit = (line: string, previous: string): boolean =>
  line === "" || previous === "" || ITEM.test(line) || line.startsWith("|") || levelOf(line) > 0;

// A unit is one paragraph, list item, table row, code block, heading or blank line.
const unitsOf = (text: string): ReadonlyArray<string> => {
  const lines = text.split("\n");
  const code = codeLines(lines);
  const units: string[][] = [];

  for (const [index, line] of lines.entries()) {
    const inCode = code[index] && code[index - 1];

    if (index === 0 || (!inCode && startsUnit(line, lines[index - 1] ?? ""))) {
      units.push([line]);
    } else {
      units.at(-1)?.push(line);
    }
  }

  return units.map((unit) => unit.join("\n"));
};

// Numbers go up by one again in each list that lost an item.
const renumbered = (units: ReadonlyArray<string>): ReadonlyArray<string> => {
  let last = 0;

  return units.map((unit) => {
    if (NUMBER.test(unit)) {
      last += 1;

      return unit.replace(NUMBER, String(last));
    }

    if (levelOf(unit) > 0 || (unit !== "" && !/^\s/u.test(unit))) {
      last = 0;
    }

    return unit;
  });
};

const withoutEmptySections = (units: ReadonlyArray<string>): ReadonlyArray<string> =>
  units.filter((unit, index) => {
    const next = units.slice(index + 1).find((other) => other !== "");
    const level = levelOf(unit);

    return level === 0 || (next !== undefined && (levelOf(next) === 0 || levelOf(next) > level));
  });

// Removes each section, paragraph, list item and table row that matches.
export const withoutUnits = (text: string, matches: Test): string => {
  const units = unitsOf(withoutSections(text, matches));
  const kept = units.filter((unit) => !matches(unit));

  if (kept.length === units.length) {
    return `${units.join("\n").trimEnd()}\n`;
  }

  return `${withoutEmptySections(renumbered(kept))
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trimEnd()}\n`;
};
