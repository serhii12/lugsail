type Test = (text: string) => boolean;

type Lines = ReadonlyArray<string>;

const indentOf = (line: string): number => line.length - line.trimStart().length;

// A bare # splits a comment into paragraphs.
const isCommentText = (line = ""): boolean => /^\s*#\s*\S/u.test(line);

// The end of the lines that are indented below this one.
const blockEnd = (lines: Lines, start: number): number => {
  const indent = indentOf(lines[start] ?? "");
  let end = start + 1;

  for (let index = end; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    if (line !== "" && indentOf(line) <= indent) {
      break;
    }

    if (line !== "") {
      end = index + 1;
    }
  }

  return end;
};

const commentStart = (lines: Lines, index: number): number => {
  let start = index;

  while (isCommentText(lines[start - 1])) {
    start -= 1;
  }

  return start;
};

const commentEnd = (lines: Lines, index: number): number => {
  let end = index;

  while (isCommentText(lines[end])) {
    end += 1;
  }

  return end;
};

const isEnv = (line: string): boolean => /^\s*env:$/u.test(line);

// What a step runs. The values that it passes on do not decide what it is for.
const purposeOf = (lines: Lines, start: number, end: number): string => {
  const kept: string[] = [];

  for (let index = start; index < end; index += 1) {
    const line = lines[index] ?? "";

    if (isEnv(line)) {
      index = blockEnd(lines, index) - 1;
    } else if (!isCommentText(line)) {
      kept.push(line);
    }
  }

  return kept.join("\n");
};

const rangeToDrop = (
  lines: Lines,
  index: number,
  matches: Test,
): readonly [number, number] | undefined => {
  const line = lines[index] ?? "";
  const start = commentStart(lines, index);

  if (isCommentText(line)) {
    return matches(line) ? [start, commentEnd(lines, index)] : undefined;
  }

  const end = blockEnd(lines, index);
  const isItem = /^\s*- /u.test(line);

  // A key with lines below it can hold shared parts, and a step is broken without its command.
  const isValue = end === index + 1 && !/^\s*(?:name|run|uses):/u.test(line);

  return (isItem || isValue) && matches(purposeOf(lines, index, end)) ? [start, end] : undefined;
};

const without = (lines: Lines, start: number, end: number): Lines => {
  const leavesTwoBlanks = lines[end] === "" && (lines[start - 1] ?? "") === "";

  return [...lines.slice(0, start), ...lines.slice(leavesTwoBlanks ? end + 1 : end)];
};

// Removes each list item, single line and comment that matches, with the comment above it.
export const withoutEntries = (text: string, matches: Test): string => {
  let lines: Lines = text.split("\n");

  // From the top, so a step is judged as a whole before its lines are.
  for (let index = 0; index < lines.length; index += 1) {
    const range = rangeToDrop(lines, index, matches);

    if (range !== undefined) {
      lines = without(lines, ...range);
      index = range[0] - 1;
    }
  }

  // An `env:` with nothing left below it makes a workflow invalid.
  return lines
    .filter((line, index) => !isEnv(line) || blockEnd(lines, index) > index + 1)
    .join("\n");
};

// Removes a job of a workflow, and its name from the jobs that wait for it.
export const withoutJob = (text: string, job: string): string => {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${job}:`);

  if (start === -1) {
    return text;
  }

  return without(lines, commentStart(lines, start), blockEnd(lines, start))
    .map((line) =>
      line.replace(/(?<=^\s*needs: \[).*(?=\]$)/u, (needed) =>
        needed
          .split(/,\s*/u)
          .filter((name) => name !== job)
          .join(", "),
      ),
    )
    .join("\n");
};
