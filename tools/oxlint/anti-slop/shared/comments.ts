import type { Comment, SourceCode } from "vite-plus/lint/plugins";

const TOOL =
  /^\s*(?:@ts-|@vite|@jsx|@preserve\b|!|[@#]__\w+__|[@#]\s*source(?:mapping)?url|(?:oxlint|oxfmt|prettier|react-doctor|biome)-|eslint|istanbul\b|(?:v8|c8|node:coverage) (?:ignore|disable|enable)|webpack\w+:|\/\s*<(?:reference|amd))/iu;

const TAG = /(?:^|[\s{])@[a-z]/iu;

const SAFETY = /^\s*SAFETY\s*:/u;

const LICENSE =
  /^\W*(?:@license\b|spdx-|licensed under\b|copyright\b.*(?:\b(?:19|20)\d\d\b|\(c\)|©)|©|(?:the )?(?:mit|isc|(?:apache|bsd|mpl|[al]?gpl)[-\w.]*)(?: license)?\W*$)/iu;

// A comment, or `//` lines that follow each other. A reader sees them as one comment.
export interface CommentUnit {
  readonly comments: readonly Comment[];
  readonly lines: readonly string[];
  readonly loc: Comment["loc"];
  readonly start: number;
  readonly end: number;
  // Other comments right above or below are not part of it, but can carry on its sentence.
  readonly alone: boolean;
}

export const isJsdoc = ({ type, value }: Comment): boolean =>
  type === "Block" && /^\*(?!\*)/u.test(value);

export const linesOf = ({ type, value }: Comment): readonly string[] =>
  type === "Line"
    ? [value.replace(/^ /u, "")]
    : value.split("\n").map((line) => line.replace(/^\s*(?:\*(?!\*) ?)?/u, ""));

export const isSeparator = (line: string): boolean =>
  /^[-=*_#~/─━═]{4,}$/u.test(line.replaceAll(/\s/gu, ""));

// The separators that a fix may delete. The other marks can be part of a drawing.
export const isPlainSeparator = (line: string): boolean =>
  isSeparator(line) && /^[-=*_#~\s]*$/u.test(line);

export const hasText = (line: string): boolean => line.trim() !== "" && !isSeparator(line);

export const ownLines = (text: string, { start, end }: { start: number; end: number }): boolean =>
  /^[ \t]*$/u.test(text.slice(text.lastIndexOf("\n", start - 1) + 1, start)) &&
  /^[ \t\r]*(?:\n|$)/u.test(text.slice(end));

const isDirective = (comment: Comment): boolean =>
  linesOf(comment).some((line) => TOOL.test(line) || (isJsdoc(comment) && TAG.test(line)));

const isKept = (comments: readonly Comment[]): boolean =>
  comments.some(
    (comment) =>
      isDirective(comment) ||
      linesOf(comment).some((line) => SAFETY.test(line) || LICENSE.test(line)),
  );

const touches = (text: string, above: Comment | undefined, below: Comment | undefined): boolean =>
  above !== undefined &&
  below !== undefined &&
  /^[ \t\r]*\n[ \t]*$/u.test(text.slice(above.end, below.start));

const joins = (text: string, above: Comment, below: Comment): boolean =>
  [above, below].every((comment) => comment.type === "Line" && !isDirective(comment)) &&
  !SAFETY.test(below.value) &&
  ownLines(text, above) &&
  touches(text, above, below);

const groupsOf = (text: string, comments: readonly Comment[]): readonly Comment[][] => {
  const groups: Comment[][] = [];

  for (const comment of comments) {
    const group = groups.at(-1);
    const last = group?.at(-1);

    if (last !== undefined && joins(text, last, comment)) group?.push(comment);
    else groups.push([comment]);
  }

  return groups;
};

// The comments that a rule may report. The ones that a tool or a lawyer reads are left out.
export function commentUnits(sourceCode: SourceCode): readonly CommentUnit[] {
  const { text } = sourceCode;

  const groups = groupsOf(
    text,
    sourceCode.getAllComments().filter(({ type }) => type !== "Shebang"),
  );

  return groups.flatMap((comments, index) => {
    const [first] = comments;
    const last = comments.at(-1);

    if (first === undefined || last === undefined || isKept(comments)) return [];

    return [
      {
        comments,
        lines: comments.flatMap(linesOf),
        loc: { start: first.loc.start, end: last.loc.end },
        start: first.start,
        end: last.end,
        alone:
          !touches(text, groups[index - 1]?.at(-1), first) &&
          !touches(text, last, groups[index + 1]?.[0]),
      },
    ];
  });
}
