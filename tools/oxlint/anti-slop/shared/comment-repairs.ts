import type { Comment, SourceCode } from "vite-plus/lint/plugins";

import { type Deletion, deletionRange, mergeDeletions } from "./comment-deletion.ts";
import {
  type CommentPart,
  type CommentUnit,
  commentUnits,
  isNextLine,
  isSeparator,
  lineStartOf,
  restOfLine,
  textLines,
} from "./comments.ts";
import { repeats } from "./restating.ts";

// Oxlint applies one pass of fixes and drops a fix that touches the one before it. So this
// file gives each comment one repair, and each rule reports its own kind.
export type RepairKind = "restating" | "separator" | "preamble";

export interface CommentRepair {
  readonly kind: RepairKind;
  readonly loc: Comment["loc"];
  // Null when only a person can repair it.
  readonly fix: { readonly range: [number, number]; readonly text: string } | null;
}

const isTaglessJsdoc = ({ comment, lines }: CommentPart): boolean =>
  comment.type === "Block" &&
  /^\*(?!\*)/u.test(comment.value) &&
  !lines.some((line) => /^@[a-z]|\{@[a-z]/iu.test(line));

const isDecoration = (part: CommentPart): boolean =>
  textLines(part).length === 0 && (part.lines.some(isSeparator) || isTaglessJsdoc(part));

const isDecorationOnly = ({ kept, parts }: CommentUnit): boolean =>
  !kept && parts.every(isDecoration);

// The code that the comment is about: its own line, or the first line after `resume`.
const codeFor = (text: string, { parts: [first], end }: CommentUnit, resume: number): string => {
  if (first.ownLine) return restOfLine(text.slice(resume).trimStart(), 0);

  if (restOfLine(text, end).trim() !== "") return "";

  return text.slice(lineStartOf(text, first.start), first.start);
};

const isRestating = (
  text: string,
  unit: CommentUnit,
  { neighbors, resume }: { neighbors: readonly CommentUnit[]; resume: number },
): boolean => {
  const [line] = unit.text;

  if (unit.kept || line === undefined || unit.text.length > 1) return false;

  // A comment at the end of a line can carry on below. One line of a sentence is no repeat.
  const continues = neighbors.some(
    ({ start, end }) => isNextLine(text, end, unit.start) || isNextLine(text, unit.end, start),
  );

  return !continues && repeats(line, codeFor(text, unit, resume));
};

// The units that go away as a whole, with the kind that reports them.
const wholeDeletions = (
  text: string,
  units: readonly CommentUnit[],
): ReadonlyMap<CommentUnit, Deletion["kind"]> => {
  const deleted = new Map<CommentUnit, Deletion["kind"]>();
  let resume = text.length;

  // From the last comment to the first, so a comment looks past the ones deleted below it.
  for (let index = units.length - 1; index >= 0; index -= 1) {
    const unit = units[index];

    if (unit === undefined) continue;

    const after = units[index + 1];

    const skips =
      after !== undefined && deleted.has(after) && text.slice(unit.end, after.start).trim() === "";

    resume = skips ? resume : unit.end;

    const neighbors = [units[index - 1], after].filter(
      (other): other is CommentUnit =>
        other !== undefined && !other.kept && !deleted.has(other) && !isDecorationOnly(other),
    );

    if (isDecorationOnly(unit)) deleted.set(unit, "separator");
    else if (isRestating(text, unit, { neighbors, resume })) deleted.set(unit, "restating");
  }

  return deleted;
};

const deletionRepair = (sourceCode: SourceCode, deletion: Deletion): CommentRepair => {
  const range = deletionRange(sourceCode, deletion);

  return {
    kind: deletion.kind,
    loc: {
      start: deletion.first.comment.loc.start,
      end: deletion.last.comment.loc.end,
    },
    fix: range === null ? null : { range, text: "" },
  };
};

const blockWithoutSeparators = ({ comment, lines }: CommentPart, opening: string): string => {
  const raw = comment.value.replace(/^\*(?!\*)/u, "").split("\n");

  const kept = raw.flatMap((line, index) => {
    if (!isSeparator(lines[index] ?? "")) return [line];

    if (index === 0) return [""];

    return index === raw.length - 1 ? [/^\s*/u.exec(line)?.[0] ?? ""] : [];
  });

  return `${opening}${kept.join("\n")}*/`;
};

const asLineComments = (text: string, part: CommentPart): string => {
  const indent = text.slice(lineStartOf(text, part.start), part.start);
  const lines = part.lines.filter((line) => !isSeparator(line));
  const body = lines.join("\n").replace(/^\n+/u, "").trimEnd();

  return body
    .split("\n")
    .map((line) => `// ${line}`.trimEnd())
    .join(`\n${indent}`);
};

const rewriteRepair = (text: string, part: CommentPart): CommentRepair | null => {
  const { comment } = part;
  const tagless = isTaglessJsdoc(part);

  if (!tagless && !part.lines.some(isSeparator)) return null;

  const isJsdoc = /^\*(?!\*)/u.test(comment.value);
  const block = blockWithoutSeparators(part, isJsdoc && !tagless ? "/**" : "/*");
  const output = tagless && part.ownLine && !part.inJsx ? asLineComments(text, part) : block;

  return {
    kind: tagless ? "preamble" : "separator",
    loc: comment.loc,
    // Both texts start with a slash. To leave it alone keeps this fix off the one before it.
    fix: { range: [comment.start + 1, comment.end], text: output.slice(1) },
  };
};

export function commentRepairs(sourceCode: SourceCode): readonly CommentRepair[] {
  const { text } = sourceCode;
  const units = commentUnits(sourceCode);
  const whole = wholeDeletions(text, units);
  const deletions: Deletion[] = [];
  const rewrites: CommentRepair[] = [];

  for (const unit of units) {
    const kind = whole.get(unit);

    if (kind !== undefined) {
      const [first] = unit.parts;
      deletions.push({ kind, first, last: unit.parts.at(-1) ?? first, partial: false });
      continue;
    }

    if (unit.kept) continue;

    for (const part of unit.parts) {
      if (isDecoration(part)) {
        deletions.push({ kind: "separator", first: part, last: part, partial: true });
        continue;
      }

      const rewrite = rewriteRepair(text, part);

      if (rewrite !== null) rewrites.push(rewrite);
    }
  }

  return [
    ...mergeDeletions(text, deletions).map((deletion) => deletionRepair(sourceCode, deletion)),
    ...rewrites,
  ];
}

// Comments that no fix deletes. A rule for a person reads only these.
export function lastingUnits(sourceCode: SourceCode): readonly CommentUnit[] {
  const units = commentUnits(sourceCode);
  const whole = wholeDeletions(sourceCode.text, units);

  return units.filter((unit) => !unit.kept && !whole.has(unit));
}
