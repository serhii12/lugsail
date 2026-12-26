import { noJsdocWithoutTagsRule } from "../../../../tools/oxlint/anti-slop/rules/no-jsdoc-without-tags.ts";
import { noRestatingCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-restating-comments.ts";
import { noSectionCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-section-comments.ts";
import { ruleTester } from "./rule-tester.ts";

const FIXING_RULES = {
  separator: noSectionCommentsRule,
  preamble: noJsdocWithoutTagsRule,
} as const;

type MessageId = keyof typeof FIXING_RULES;

const languageOptions = { parserOptions: { lang: "tsx" as const } };

const tester = ruleTester();

const fixes = (
  messageId: MessageId,
  cases: readonly { name: string; code: string; output: string; reports?: number }[],
) => {
  tester.run(`${messageId} fix`, FIXING_RULES[messageId], {
    valid: [],
    invalid: cases.map(({ reports = 1, ...fix }) => ({
      ...fix,
      languageOptions,
      errors: Array.from({ length: reports }, () => ({ messageId })),
    })),
  });
};

const reportsOnly = (messageId: MessageId, cases: readonly string[]) => {
  tester.run(`${messageId} report with no fix`, FIXING_RULES[messageId], {
    valid: [],
    invalid: cases.map((code) => ({
      code,
      output: null,
      languageOptions,
      errors: [{ messageId }],
    })),
  });
};

fixes("separator", [
  {
    name: "deletes the line inside a block and keeps the text",
    code: "/*\n * Never reorder these.\n * -----\n * The lock comes first.\n */\nconst a = 1;\n",
    output: "/*\n * Never reorder these.\n * The lock comes first.\n */\nconst a = 1;\n",
  },
  {
    name: "deletes lines that follow each other together",
    code: "const a = 1;\n// ----\n// ****\n// ~~~~\nconst b = 1;\n",
    output: "const a = 1;\nconst b = 1;\n",
  },
  {
    name: "deletes a block with nothing else",
    code: "const a = 2;\n/*\n * ____\n */\nconst b = 1;\n",
    output: "const a = 2;\nconst b = 1;\n",
  },
  {
    name: "leaves one blank line",
    code: "const a = 1;\n\n// -----\n\nconst b = 1;\n",
    output: "const a = 1;\n\nconst b = 1;\n",
  },
  {
    name: "leaves no blank line at the start of the file",
    code: "// -----\n\nconst a = 5;\n",
    output: "const a = 5;\n",
  },
  {
    name: "deletes the line between two cases",
    code: "switch (a) {\n  // ----\n  case 1:\n    // ----\n    b();\n  // ----\n  case 2:\n  // ----\n  case 3:\n}\n",
    output: "switch (a) {\n  case 1:\n    b();\n  case 2:\n  case 3:\n}\n",
    reports: 4,
  },
  {
    name: "leaves no blank line at the start of a block",
    code: "const f = () => {\n  // -----\n\n  g();\n};\n",
    output: "const f = () => {\n  g();\n};\n",
  },
]);

reportsOnly("separator", [
  "const a = 1; // -----",
  "const f = () => {\n  // -----\n};",
  "// oxfmt-ignore\nexport function f() {\n  // Keep this hazard! \n\n  // -----\n}\n",
  "// ─────\nconst a = 1;",
  "/*****\n * The lock comes first.\n *****/\nconst a = 1;",
  "/**\n * -----\n * The lock comes first.\n */\nconst a = 1;",
  "@dec([\n  // ----\n  1,\n])\nexport class Foo {}",
  "switch (\n  // ----\n  x\n) {\n}",
]);

fixes("preamble", [
  {
    name: "keeps the indent, the blank lines and the layout of the text",
    code: "class A {\n\t/**\n\t * Closes *idle* sockets:\n\t *\n\t *   - `a/b` first\n\t */\n\ta = 1;\n}\n",
    output: "class A {\n\t// Closes *idle* sockets:\n\t//\n\t//   - `a/b` first\n\ta = 1;\n}\n",
  },
]);

reportsOnly("preamble", [
  "/** Legacy SDK requires this.\u2028export const leak = 2; */\nconst a = 1;",
  "/** Legacy SDK requires this.\rexport const leak = 2; */\nconst a = 1;",
  "/**\n  No star here.\n */\nconst a = 1;",
  "/** */\nconst a = 1;",
  "// The pool\n/** closes. */\nconst a = 1;",
]);

const REPEATS = [
  "// -----\n// Read row\n// -----\nexport async function readRow() {}",
  "// Max HTTP lines\nexport const MAX_HTTP_LINES = 1;",
  "// http server\nexport default abstract class HTTPServer {}",
];

const NOT_A_REPEAT = [
  above("// The user name"),
  above("// user name\n// comes from the session."),
  above("const a = 1; // It is not the\n// user name"),
  "// extends\nexport default class extends Base {}",
];

tester.run("restating reports only the exact name", noRestatingCommentsRule, {
  valid: NOT_A_REPEAT.map((code) => ({ code, languageOptions })),
  invalid: REPEATS.map((code) => ({
    code,
    output: null,
    languageOptions,
    errors: [{ messageId: "restating" }],
  })),
});

function above(comment: string) {
  return `${comment}\nconst userName = 1;`;
}
