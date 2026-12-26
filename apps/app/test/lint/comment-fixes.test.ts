import { noJsdocWithoutTagsRule } from "../../../../tools/oxlint/anti-slop/rules/no-jsdoc-without-tags.ts";
import { noRestatingCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-restating-comments.ts";
import { noSectionCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-section-comments.ts";
import { ruleTester } from "./rule-tester.ts";

const FIXING_RULES = {
  restating: ["no-restating-comments", noRestatingCommentsRule],
  separator: ["no-section-comments", noSectionCommentsRule],
  preamble: ["no-jsdoc-without-tags", noJsdocWithoutTagsRule],
} as const;

type MessageId = keyof typeof FIXING_RULES;

interface Fix {
  readonly name: string;
  readonly code: string;
  readonly output: string;
  readonly reports?: number;
}

const tester = ruleTester();
const languageOptions = { parserOptions: { lang: "tsx" as const } };

// The output must also be clean for every fixing rule, so a second run changes nothing.
const fixes = (messageId: MessageId, cases: readonly Fix[]) => {
  const [name, rule] = FIXING_RULES[messageId];

  tester.run(`${name} fix`, rule, {
    valid: [],
    invalid: cases.map(({ reports = 1, ...fix }) => ({
      ...fix,
      languageOptions,
      errors: Array.from({ length: reports }, () => ({ messageId })),
    })),
  });

  for (const [other, otherRule] of Object.values(FIXING_RULES)) {
    tester.run(`${other} after a ${name} fix`, otherRule, {
      valid: cases.map((fix) => ({ name: fix.name, code: fix.output, languageOptions })),
      invalid: [],
    });
  }
};

fixes("restating", [
  {
    name: "deletes the whole line",
    code: "const c = 1;\n// Parse the body\nconst body = parseBody(c);\n",
    output: "const c = 1;\nconst body = parseBody(c);\n",
  },
  {
    name: "deletes a one-line block",
    code: "/* Parse the body */\nconst body = parseBody(c);\n",
    output: "const body = parseBody(c);\n",
  },
  {
    name: "deletes a JSDoc block with one line of text",
    code: "/**\n * Parse the query.\n */\nconst query = parseQuery(c);\n",
    output: "const query = parseQuery(c);\n",
  },
  {
    name: "deletes the separators around it",
    code: "// -----\n// Parse head\n// -----\nconst head = parseHead(c);\n",
    output: "const head = parseHead(c);\n",
  },
  {
    name: "deletes a comment at the end of its own line",
    code: "const body = parseBody(c); // parse body\nconst b = 2;\n",
    output: "const body = parseBody(c);\nconst b = 2;\n",
  },
  {
    name: "deletes a JSX comment with its braces",
    code: "const a = (\n  <p>\n    {/* Header */}\n    <Header />\n  </p>\n);\n",
    output: "const a = (\n  <p>\n    <Header />\n  </p>\n);\n",
  },
]);

fixes("separator", [
  {
    name: "keeps the text in a run of lines",
    reports: 2,
    code: "// =====\n// Never reorder: the lock comes first.\n// =====\nconst a = 1;\n",
    output: "// Never reorder: the lock comes first.\nconst a = 1;\n",
  },
  {
    name: "keeps the text in a block",
    code: "/*\n * Never reorder these.\n * -----\n * The lock comes first.\n */\nconst a = 1;\n",
    output: "/*\n * Never reorder these.\n * The lock comes first.\n */\nconst a = 1;\n",
  },
  {
    name: "keeps the text in a banner",
    code: "/***********\n * The lock comes first.\n ***********/\nconst a = 1;\n",
    output: "/*\n * The lock comes first.\n */\nconst a = 1;\n",
  },
  {
    name: "keeps JSDoc that has a tag",
    code: "/** -----\n * @deprecated Use b.\n */\nconst a = 1;\n",
    output: "/**\n * @deprecated Use b.\n */\nconst a = 1;\n",
  },
  {
    name: "deletes lines of box characters",
    code: "const a = 1;\n// ─────\nconst b = 1;\n",
    output: "const a = 1;\nconst b = 1;\n",
  },
  {
    name: "leaves one blank line between statements",
    code: "const a = 1;\n\n// -----\n\nconst b = 1;\n",
    output: "const a = 1;\n\nconst b = 1;\n",
  },
  {
    name: "leaves no blank line at the start of a block",
    code: "const f = () => {\n  // -----\n\n  g();\n};\n",
    output: "const f = () => {\n  g();\n};\n",
  },
  {
    name: "leaves no blank line at the end of a block",
    code: "const f = () => {\n  h();\n\n  // -----\n};\n",
    output: "const f = () => {\n  h();\n};\n",
  },
  {
    name: "leaves no blank line at the end of the file",
    code: "const a = 1;\n\n// -----\n",
    output: "const a = 1;\n",
  },
  {
    name: "leaves no blank line after an opening tag",
    code: "const a = (\n  <p>\n    {/* ----- */}\n\n    <b>x</b>\n  </p>\n);\n",
    output: "const a = (\n  <p>\n    <b>x</b>\n  </p>\n);\n",
  },
  {
    name: "deletes neighbors in one fix",
    code: "// -----\n// =====\n\n/* ----- */\n\n// Parse body\nconst body = parseBody(c);\n",
    output: "const body = parseBody(c);\n",
  },
]);

fixes("preamble", [
  {
    name: "turns one line into a line comment",
    code: "/** Closes idle sockets after 30 s. */\nconst a = 1;\n",
    output: "// Closes idle sockets after 30 s.\nconst a = 1;\n",
  },
  {
    name: "keeps every line and the indent",
    code: "class A {\n\t/**\n\t * Closes idle sockets.\n\t *\n\t * The pool holds five.\n\t */\n\ta = 1;\n}\n",
    output: "class A {\n\t// Closes idle sockets.\n\t//\n\t// The pool holds five.\n\ta = 1;\n}\n",
  },
  {
    name: "drops the separators inside",
    code: "/**\n * -----\n * Closes idle sockets.\n */\nconst a = 1;\n",
    output: "// Closes idle sockets.\nconst a = 1;\n",
  },
  {
    name: "does not comment out the code after it",
    code: "f(/** seconds */ 30);\n",
    output: "f(/* seconds */ 30);\n",
  },
  {
    name: "stays a block inside JSX",
    code: "const a = (\n  <p>\n    {/** The label is for screen readers. */}\n    <b>x</b>\n  </p>\n);\n",
    output:
      "const a = (\n  <p>\n    {/* The label is for screen readers. */}\n    <b>x</b>\n  </p>\n);\n",
  },
]);

const KEPT = [
  "// SAFETY: parse body\nconst body = parseBody(c);",
  "// SAFETY: the row was checked above.\n// -----\nconst a = b;",
  "/** SAFETY: the row was checked above. */\nconst a = b;",
  "// Never reorder: the lock comes first.\nconst lock = first();",
  "// Open the sockets\n// only after the pool is ready.\nconst sockets = open();",
  "// The pool closes idle\n// sockets\nconst sockets = open();",
  "// The pool closes every idle socket, so open\n// sockets\nconst sockets = open();",
  "const a = 1; // the pool closes idle\n// sockets\nconst sockets = open();",
  "// parse 本体 body\nconst body = parseBody(c);",
  "// Order: read,\n// ...\n// write.\nconst a = 1;",
  "/* Copyright 2026 Example\n * -----\n */\nconst a = 1;",
];

for (const [name, rule] of Object.values(FIXING_RULES)) {
  tester.run(`${name} keeps a reason`, rule, {
    valid: KEPT.map((code) => ({ code, languageOptions })),
    invalid: [],
  });
}

// The formatter runs before the fix, so a fix must not leave code that it would reflow.
tester.run("no fix where the code would reflow", noSectionCommentsRule, {
  valid: [],
  invalid: [
    "const a = [\n  // -----\n  1,\n];",
    "type A =\n  // -----\n  'a' | 'b';",
    "const f = () => {\n  // -----\n};",
    "const a = (\n  <p>\n    {/* ----- */}\n    text\n  </p>\n);",
  ].map((code) => ({
    code,
    output: null,
    languageOptions,
    errors: [{ messageId: "separator" }],
  })),
});
