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

  // A second run changes nothing.
  for (const [other, rule] of Object.entries(FIXING_RULES)) {
    tester.run(`${other} after a ${messageId} fix`, rule, {
      valid: cases.map(({ name, output }) => ({ name, code: output, languageOptions })),
      invalid: [],
    });
  }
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
    name: "deletes the line and keeps the sentence beside it",
    code: "// ====\n// Never reorder: the lock comes first.\n// = = = =\nconst a = 1;\n",
    output: "// Never reorder: the lock comes first.\nconst a = 1;\n",
    reports: 2,
  },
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
    name: "keeps the blank line under a comment about the file",
    code: "// Tenants keep data apart.\n// -----\n\nconst a = 1;\n",
    output: "// Tenants keep data apart.\n\nconst a = 1;\n",
  },
  {
    name: "keeps the blank line under a license",
    code: "/* Copyright 2026 Example */\n\n// -----\n\nconst a = 1;\n",
    output: "/* Copyright 2026 Example */\n\nconst a = 1;\n",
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
  {
    name: "touches no other line of an ignored function",
    code: "// oxfmt-ignore\nexport function f() {\n  // Keep this hazard! \n  // -----\n  g( );\n}\n",
    output: "// oxfmt-ignore\nexport function f() {\n  // Keep this hazard! \n  g( );\n}\n",
  },
]);

reportsOnly("separator", [
  "const a = <p><b>left</b> {/* ----- */}\n<i>right</i></p>;",
  "const a = (\n  <p>\n    hello {/* ----- */}\n    <b>world</b>\n  </p>\n);",
  "const a = (\n  <p>\n    {/* ----- */}\n    <b>world</b>\n  </p>\n);",
  "const a = 1; // -----",
  "const a = [\n  // -----\n  1,\n];",
  "const a = {\n  // -----\n  b: 1,\n};",
  "f(\n  // -----\n  1,\n);",
  "f(/* ----- */ 1);",
  "type A =\n  // -----\n  'a' | 'b';",
  "const f = () => {\n  // -----\n};",
  "// oxfmt-ignore\nexport function f() {\n  // Keep this hazard! \n\n  // -----\n}\n",
  "// ─────\nconst a = 1;",
  "/*****\n * The lock comes first.\n *****/\nconst a = 1;",
  "/**\n * -----\n * The lock comes first.\n */\nconst a = 1;",
  "// ----\u2028g();\nconst a = 1;",
  "@dec([\n  // ----\n  1,\n])\nexport class Foo {}",
  "@dec({\n  // ----\n  a: 1,\n})\nexport class Foo {}",
  "@dec({\n  a:\n    // ----\n    1,\n})\nexport class Foo {}",
  "switch (\n  // ----\n  x\n) {\n}",
]);

fixes("preamble", [
  {
    name: "turns one line into a line comment",
    code: "/** Closes idle sockets after 30 s. */\nconst a = 1;\n",
    output: "// Closes idle sockets after 30 s.\nconst a = 1;\n",
  },
  {
    name: "keeps every character of the text",
    code: "/** Matches foo**/\nconst a = 1;\n",
    output: "// Matches foo*\nconst a = 1;\n",
  },
  {
    name: "keeps the indent, the blank lines and the layout of the text",
    code: "class A {\n\t/**\n\t * Closes *idle* sockets:\n\t *\n\t *   - `a/b` first\n\t */\n\ta = 1;\n}\n",
    output: "class A {\n\t// Closes *idle* sockets:\n\t//\n\t//   - `a/b` first\n\ta = 1;\n}\n",
  },
]);

reportsOnly("preamble", [
  "/** Legacy SDK requires this.\u2028export const leak = 2; */\nconst a = 1;",
  "/** Legacy SDK requires this.\u2029export const leak = 2; */\nconst a = 1;",
  "/** Legacy SDK requires this.\rexport const leak = 2; */\nconst a = 1;",
  "f(/** seconds */ 30);",
  "const a = 1; /** seconds */",
  "const a = {\n  /** Seconds. */\n  b: 1,\n};",
  "const a = (\n  <p>\n    {/** For screen readers. */}\n    <b>x</b>\n  </p>\n);",
  "/**\n  No star here.\n */\nconst a = 1;",
  "/** */\nconst a = 1;",
  "// The pool\n/** closes. */\nconst a = 1;",
  "@dec(\n  /** Keeps order. */\n  1,\n)\nexport class Foo {}",
  "@dec({\n  /** Keeps order. */\n  a: 1,\n})\nexport class Foo {}",
  "switch (\n  /** Must branch on raw code. */\n  x\n) {\n}",
]);

const REPEATS = [
  "// user name\nconst userName = 1;",
  "/** user name */\nconst userName = 1;",
  "/**\n * user name\n */\nexport const userName = 1;",
  "// -----\n// Read row\n// -----\nexport async function readRow() {}",
  "// Max HTTP lines\nexport const MAX_HTTP_LINES = 1;",
  "// http server\nexport default abstract class HTTPServer {}",
];

const NOT_A_REPEAT = [
  above("// name user"),
  above("// The user name"),
  above("// user name!"),
  above("// user name 2"),
  above("// user name\n// comes from the session."),
  above("// It is not the\n// user name"),
  above("const a = 1; // It is not the\n// user name"),
  above("// SAFETY: user name"),
  "// user name\n\nconst userName = 1;",
  "// user name\nsave(userName);",
  "const a = [\n  // user name\n  userName,\n];",
  '// Import React\nimport React from "react";',
  "// Return the value\nreturn value;",
  "// enum\nexport const enum Direction { Up = 1 }",
  "// extends\nexport default class extends Base {}",
  "// implements\nexport default class implements I {}",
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
