import type { Comment, SourceCode } from "vite-plus/lint/plugins";

const DIRECTIVE =
  /^\s*(?:(?:oxlint|eslint|biome|prettier|react-doctor)-|@ts-|@vite|@jsx|(?:istanbul|c8|v8) ignore\b|\/\s*<(?:reference|amd))/iu;

const SAFETY = /^[\s*]*SAFETY\s*:/u;

const LICENSE = /^\W*(?:@license\b|@preserve\b|copyright\b|spdx-|licensed under\b)/imu;

const SEPARATOR = /^[-=_*#~+/.─━═—]{3,}$/u;

// One comment, with the braces around it when it is a JSX child.
export interface CommentPart {
  readonly comment: Comment;
  readonly start: number;
  readonly end: number;
  readonly inJsx: boolean;
  readonly ownLine: boolean;
  readonly lines: readonly string[];
}

// Comments on lines that follow each other. A reader sees them as one comment.
export interface CommentUnit {
  readonly parts: readonly [CommentPart, ...CommentPart[]];
  readonly start: number;
  readonly end: number;
  readonly loc: Comment["loc"];
  readonly kept: boolean;
  readonly text: readonly string[];
}

// An ellipsis stands for left-out text, so it is not decoration.
export function isSeparator(line: string): boolean {
  const marks = line.replaceAll(/\s/gu, "");

  return marks !== "..." && SEPARATOR.test(marks);
}

export function textLines(part: CommentPart): readonly string[] {
  return part.lines.filter((line) => line.trim() !== "" && !isSeparator(line));
}

export function lineStartOf(text: string, offset: number): number {
  return offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
}

export function restOfLine(text: string, offset: number): string {
  return text.slice(offset).split("\n", 1)[0] ?? "";
}

// True when nothing but one line break stands between the two offsets.
export function isNextLine(text: string, end: number, start: number): boolean {
  return /^[^\S\n]*\n[^\S\n]*$/u.test(text.slice(end, start));
}

function linesOf(comment: Comment): readonly string[] {
  if (comment.type === "Line") return [comment.value.replace(/^\s/u, "").trimEnd()];

  return comment.value
    .replace(/([^\s*])[^\S\n]*\*+$/u, "$1")
    .split("\n")
    .map((line) => line.replace(/^\s*\*?\s?/u, "").trimEnd());
}

function jsxChildRange(sourceCode: SourceCode, comment: Comment): readonly [number, number] | null {
  const container = sourceCode.getNodeByRangeIndex(comment.start)?.parent;

  if (container?.type !== "JSXExpressionContainer") return null;

  if (container.expression.type !== "JSXEmptyExpression") return null;

  const beside =
    sourceCode.text.slice(container.start + 1, comment.start) +
    sourceCode.text.slice(comment.end, container.end - 1);

  return beside.trim() === "" ? [container.start, container.end] : null;
}

function toPart(sourceCode: SourceCode, comment: Comment): CommentPart {
  const { text } = sourceCode;
  const range = jsxChildRange(sourceCode, comment);
  const [start, end] = range ?? [comment.start, comment.end];
  const beside = text.slice(lineStartOf(text, start), start) + restOfLine(text, end);

  return {
    comment,
    start,
    end,
    inJsx: range !== null,
    ownLine: beside.trim() === "",
    lines: linesOf(comment),
  };
}

const isKept = (parts: readonly CommentPart[]): boolean =>
  parts.some(
    ({ comment }, index) =>
      LICENSE.test(comment.value) ||
      (index === 0 && (DIRECTIVE.test(comment.value) || SAFETY.test(comment.value))),
  );

const joins = (text: string, parts: readonly CommentPart[], next: CommentPart): boolean => {
  const last = parts.at(-1);

  if (last === undefined || !last.ownLine || !next.ownLine) return false;

  if (!isNextLine(text, last.end, next.start)) return false;

  if (DIRECTIVE.test(last.comment.value) || DIRECTIVE.test(next.comment.value)) return false;

  if (SAFETY.test(next.comment.value)) return false;

  // Only `//` lines continue a kept comment. A block beside it is a comment of its own.
  return !isKept(parts) || (last.comment.type === "Line" && next.comment.type === "Line");
};

const toUnit = (parts: readonly [CommentPart, ...CommentPart[]]): CommentUnit => {
  const [first] = parts;
  const last = parts.at(-1) ?? first;

  return {
    parts,
    start: first.start,
    end: last.end,
    loc: { start: first.comment.loc.start, end: last.comment.loc.end },
    kept: isKept(parts),
    text: parts.flatMap(textLines),
  };
};

export function commentUnits(sourceCode: SourceCode): readonly CommentUnit[] {
  const groups: [CommentPart, ...CommentPart[]][] = [];

  for (const comment of sourceCode.getAllComments()) {
    if (comment.type === "Shebang") continue;

    const part = toPart(sourceCode, comment);
    const group = groups.at(-1);

    if (group !== undefined && joins(sourceCode.text, group, part)) group.push(part);
    else groups.push([part]);
  }

  return groups.map(toUnit);
}
