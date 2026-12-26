import { minifySync, parseSync, transformWithOxc } from "vite";
import { afterAll, expect, it } from "vite-plus/test";

import { openSampleFolder } from "./check-files.ts";

// COMMENT_FILES=5000 COMMENT_SEED=1 vp test run test/lint/comment-fixes.property.test.ts
const FILES = Number(process.env["COMMENT_FILES"] ?? 200);
const SEED = Number(process.env["COMMENT_SEED"] ?? Date.now() % 1_000_000);

const TEXTS = [
  "----",
  "= = = =",
  "****",
  "---",
  "─────",
  "../..",
  "user name",
  "User name",
  "the user name %",
  "not user name %",
  "read row",
  "Never reorder lock %: it comes first.",
  "Keep hazard %! ",
  "Matches foo % *",
  "0 <= x < %",
  "a -> b%",
  "https://example.com/%",
  "Phase 1: lock %",
  "SAFETY: row % was checked.",
  "Copyright 2026 Example",
  "@deprecated Use b.",
  "@ts-ignore",
  "@__PURE__",
  "oxfmt-ignore",
  "oxlint-disable-next-line no-console",
  "",
];

const STATEMENTS = [
  "const userName = 1;",
  "export const user_name = 2;",
  "function readRow() { @ return 1; @ }",
  "export class ReadRow { @ a = 1; @ b() {} @ }",
  "interface UserName { @ a: string; @ }",
  "type UserName = @ 'a' | @ 'b';",
  "const list = [ @ 1, @ 2 ];",
  "const map = { @ a: 1, @ b: 2 };",
  "call( @ 1, @ 2 );",
  "switch (a) { @ case 1: @ b(); @ break; @ default: }",
  "if (a) { @ } @ else { b(); }",
  "const text = `// ---- ${ @ a } /** b */`;",
  'const url = "// user name"; @',
  "const jsx = <p>left {@} <b>right</b>\n{@}\n<i>end</i> // ---- </p>;",
  "const jsx = <><b>left</b> {@}\n<i>{@}</i></>;",
  "a = b @\n(c);",
  "@",
];

const BREAKS = ["\n", "\n", "\n", "\n\n", " "];

// Mulberry32, so a failing seed can run again.
const randomFrom = (seed: number) => {
  let state = seed;

  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };

  return <T>(values: readonly [T, ...T[]] | readonly T[]): T =>
    values[Math.floor(next() * values.length)]!;
};

type Pick = ReturnType<typeof randomFrom>;

// Each reason gets its own number, so a lost one cannot hide behind an equal one.
let reasons = 0;

const textFrom = (pick: Pick): string => {
  reasons += 1;

  return pick(TEXTS).replace("%", String(reasons));
};

const blockComment = (pick: Pick): string => {
  const open = pick(["/*", "/**", "/**"]);
  const lines = Array.from({ length: pick([1, 1, 2, 3]) }, () => textFrom(pick));

  if (lines.length === 1) return `${open} ${lines[0]}${pick([" ", ""])}*/`;

  const end = pick(["\n */", "\n */", "\u2028export const leak = 1; */", "\rleak */", " */"]);

  return `${open}\n${lines.map((line) => ` * ${line}`).join("\n")}${end}`;
};

const comment = (pick: Pick, inJsx: boolean): string =>
  inJsx || pick([true, false]) ? blockComment(pick) : `// ${textFrom(pick)}\n`;

const fill = (pick: Pick, template: string): string =>
  template.replaceAll(/\{@\}|@/gu, (hole) => {
    const inJsx = hole === "{@}";

    if (inJsx) return `{${comment(pick, true)}}`;

    const count = pick([0, 1, 1, 2, 3]);

    return (
      Array.from({ length: count }, () => pick(BREAKS) + comment(pick, false)).join("") +
      pick(BREAKS)
    );
  });

const programOf = (pick: Pick): string =>
  Array.from(
    { length: pick([1, 2, 3, 4]) },
    () => fill(pick, `@${pick(STATEMENTS)}`) + pick(["\n", "\n\n"]),
  ).join("");

// The formatter can split one JSX text into two. They render the same, so they are joined here.
const emit = async (code: string): Promise<string> => {
  const { code: output } = await transformWithOxc(code, "sample.tsx", { sourcemap: false });
  const { code: compact } = minifySync("sample.js", output, { compress: false, mangle: false });

  return compact.replaceAll("`,`", "");
};

const isSeparatorOnly = (value: string): boolean =>
  /^[-=*_#~]{4,}$/u.test(value.replaceAll(/\s/gu, ""));

const commentsOf = (code: string) =>
  parseSync("sample.tsx", code).comments.map(({ type, value, start }) => ({
    type,
    value,
    // Separator lines go too, so the name is on the first line after them.
    below:
      code
        .slice(start)
        .split("\n")
        .slice(1)
        .find((line) => !isSeparatorOnly(line.replace("//", ""))) ?? "",
  }));

type Found = ReturnType<typeof commentsOf>[number];

const withoutSeparators = (value: string): string =>
  value
    .split("\n")
    .filter((line, index) => index === 0 || !isSeparatorOnly(line.replace(/^\s*\*/u, "")))
    .join("\n");

const NAME = /^(?:user name|read row)$/iu;

const isNameOnly = ({ type, value, below }: Found): boolean =>
  type === "Line" &&
  NAME.test(value.trim()) &&
  below.replaceAll(/[\s_]/gu, "").toLowerCase().includes(value.replaceAll(" ", "").toLowerCase());

// Pairs off the comments that are in both. What is left on each side is what the fix changed.
const changed = (before: readonly Found[], after: readonly Found[]) => {
  const left = [...after];

  const gone = before.filter(({ type, value }) => {
    const index = left.findIndex((other) => other.type === type && other.value === value);

    if (index !== -1) left.splice(index, 1);

    return index === -1;
  });

  return { gone, added: left };
};

const unexplained = (before: string, after: string): readonly string[] => {
  const all = commentsOf(before);
  const left = commentsOf(after);
  const { gone, added } = changed(all, left);
  const addedLines = new Set(added.map(({ value }) => value.trim()));
  const names = new Set(left.map(({ value }) => value.trim()).filter((text) => NAME.test(text)));

  // Two equal comments cannot be told apart, so the repeats are counted.
  const isRepeat = ({ value }: Found) =>
    gone.filter((other) => other.value === value).length <=
    all.filter((other) => other.value === value && isNameOnly(other)).length;

  const isRewrite = ({ type, value }: Found) =>
    type === "Block" &&
    value
      .replace(/^\*/u, "")
      .split("\n")
      .map((line, index) => (index === 0 ? line : line.replace(/^\s*\*? ?/u, "")).trim())
      .every((line) =>
        [line === "", isSeparatorOnly(line), addedLines.has(line), names.has(line)].includes(true),
      );

  // A block can lose only its separator lines.
  const isTrimmed = ({ type, value }: Found) =>
    type === "Block" && added.some((other) => other.value === withoutSeparators(value));

  return gone
    .filter((found) => !isSeparatorOnly(found.value) && !isRepeat(found))
    .filter((found) => !isRewrite(found) && !isTrimmed(found))
    .map(({ value }) => value);
};

const folder = openSampleFolder();

afterAll(folder.remove);

// Some mixes are no valid program, such as one name declared twice, so more are made than used.
const sampleFiles = async (pick: Pick): Promise<readonly (readonly [string, string])[]> => {
  const programs = Array.from({ length: FILES * 3 }, () => programOf(pick));
  const emitted = await Promise.allSettled(programs.map(emit));
  const valid = programs.filter((_, index) => emitted[index]?.status === "fulfilled");

  return valid.slice(0, FILES).map((code, index) => [`src/${index}.tsx`, code]);
};

it(
  `keeps the program and every reason (seed ${SEED}, ${FILES} files)`,
  async () => {
    const files = await sampleFiles(randomFrom(SEED));

    for (const [name, code] of files) folder.write(name, code);

    // The formatter moves comments, so the fixes are compared with its output. Some files need
    // two runs before it stops.
    folder.vp("fmt", "src");
    folder.vp("fmt", "src");
    const formatted = new Map(files.map(([name]) => [name, folder.read(name)]));
    folder.vp("check", "--fix", "src");

    const results = await Promise.all(
      files.map(async ([name, code]) => {
        const before = formatted.get(name) ?? "";
        const after = folder.read(name);

        const found = {
          code,
          errors: parseSync(name, after).errors,
          emitted: await emit(after),
          lost: unexplained(before, after),
        };

        expect(found).toEqual({ code, errors: [], emitted: await emit(code), lost: [] });

        return before !== after;
      }),
    );

    expect(files).toHaveLength(FILES);
    // Guards against a run where the rules never loaded.
    expect(results.filter(Boolean).length).toBeGreaterThan(FILES / 20);
    expect(folder.vp("fmt", "--check", "src").output).toContain("correct format");
  },
  30_000 + FILES * 50,
);
