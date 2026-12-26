import { noFileHeaderCommentRule } from "../../../../tools/oxlint/anti-slop/rules/no-file-header-comment.ts";
import { noJsdocWithoutTagsRule } from "../../../../tools/oxlint/anti-slop/rules/no-jsdoc-without-tags.ts";
import { noNarrationCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-narration-comments.ts";
import { noRestatingCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-restating-comments.ts";
import { noSectionCommentsRule } from "../../../../tools/oxlint/anti-slop/rules/no-section-comments.ts";
import comments from "../../../../tools/oxlint/comments/index.ts";
import { INTERFACE_FILES, ruleTester } from "./rule-tester.ts";

const RULES = {
  header: noFileHeaderCommentRule,
  preamble: noJsdocWithoutTagsRule,
  narration: noNarrationCommentsRule,
  restating: noRestatingCommentsRule,
  section: noSectionCommentsRule,
  opening: comments.rules["interface-opening"]!,
  long: comments.rules["max-comment-lines"]!,
  process: comments.rules["no-process-comments"]!,
} as const;

const SERVER = "/repo/apps/app/src/server";
const INTERFACE = `${SERVER}/business/tenants/tenants.ts`;
const INTERNAL = `${SERVER}/business/tenants/internal/rename.ts`;

const settings = { comments: { interfaceFiles: INTERFACE_FILES } };
const languageOptions = { parserOptions: { lang: "tsx" as const } };

const good = (code: string, filename = INTERNAL) => ({ code, filename, settings, languageOptions });

const bad = (messageId: string, code: string, filename = INTERNAL) => ({
  ...good(code, filename),
  output: null,
  errors: [{ messageId }],
});

const above = (comment: string, code = "const a = b;") => `${comment}\n${code}`;

const tester = ruleTester();

// No rule may report or change any of these.
const NEVER_REPORTED = [
  above("/** @internal */", "export const internal = 5;"),
  above("/** @deprecated */", "export const deprecated = 5;"),
  above("/** @ts-expect-error */", "const x = tsExpectError();"),
  above("/* @ts-ignore */"),
  above("/* @__PURE__ */", "const pure = makePure();"),
  above("/* #__PURE__ */", "const pure = makePure();"),
  above("// oxfmt-ignore", "const oxfmtIgnore = 1;"),
  above("// prettier-ignore", "const prettierIgnore = 1;"),
  above("// oxlint-disable-next-line no-console"),
  above('/* eslint no-console: "error" */'),
  above("// react-doctor-disable-next-line x"),
  above("/** oxfmt-ignore */"),
  above("/** v8 ignore next */"),
  above("/* eslint-disable\n * -----\n * no-console\n * no-alert\n */"),
  "// oxlint-disable no-console\n\nconst a = b;",
  "/* @vitest-environment node */\n\nconst a = b;",
  above("/* v8 ignore next */"),
  above("/* istanbul ignore next */"),
  'const a = import(/* webpackChunkName: "a" */ /* @vite-ignore */ b);',
  '/// <reference types="vite/client" />\n\nconst a = b;',
  "/** @license Example */\n\nconst a = b;",
  "// SPDX-License-Identifier: Apache-2.0\n\nconst a = b;",
  "// Apache-2.0\n\nconst a = b;",
  "/* Copyright 2026 Example\n * ------\n * Step 1: read it.\n */\n\nconst a = b;",
  "// lugsail\n// Copyright 2026 Example\n// Licensed under Apache-2.0.\n\nconst a = b;",
  above(
    "/** Reads a row.\n * ------\n * It fails when {@link b} is gone.\n * @throws When it fails.\n */",
  ),
  above("// SAFETY: the row\n// was checked\n// above."),
  above("// 0 <= x < 100", "const y = clamp(x, 0, 100);"),
  above("// Not in production!", 'const a = env !== "production" ? notFound() : ok();'),
  above("// tenant -> user -> session", "const { session, user, tenant } = c;"),
  above("// https://example.com/docs/auth", 'const docs = fetch("https://example.com/auth");'),
  above("// ../..", 'resolve("..", "..");'),
  above("// Parse body", "const body = parseBody();"),
  above("// The brand color is #09c."),
  above("// P1 and P2 are the control points of the curve."),
  above("// The link ends in ?key=S1 on purpose."),
  above("// === is required, because 0 is a valid ID."),
  above("// --- is the YAML mark for a new document."),
  above("// Section 4.2 of RFC 9457 allows more fields."),
  above("// The agent created a draft approval, so a person must confirm."),
  above("// The page size is as requested by the client."),
  above("// Keys rotate in phase 2 of the handshake."),
  above("// Must load before routes so StyleX registers tokens first.", 'import "./global.css";'),
];

for (const [name, rule] of Object.entries(RULES)) {
  tester.run(`${name} leaves alone`, rule, {
    valid: NEVER_REPORTED.map((code) => good(code)),
    invalid: [],
  });
}

tester.run("no-section-comments", RULES.section, {
  valid: [
    above("// The hook waits for\n// part 2 of the body."),
    above("// --changed reruns every test."),
    above("// __Host- cookies need a secure origin."),
    above("// The table is\n// ---\n// three dashes"),
  ].map((code) => good(code)),
  invalid: [
    "// ==== Helpers ====",
    "// ── Helpers ──",
    "// ** Helpers **",
    "// -- Helpers",
    "// ## Helpers",
    "// #region Helpers",
    "// Phase 1: the lock",
    "// Phase 1",
    "// Section 3. Helpers",
  ].map((comment) => bad("section", above(comment, "const phase = 1;"))),
});

tester.run("no-narration-comments", RULES.narration, {
  valid: [
    "// Order matters: the lock comes first.",
    "// The ID is generated by the database.",
    "// The cursor moved past the last row.",
    "// The next row, validate it later.",
    "// Phase 1: the lock",
    "// Step 1: read the file",
  ].map((comment) => good(above(comment))),
  invalid: [
    "// Added as requested",
    "// The agent wrote this",
    "// Generated by Claude.",
    "// Written by Gemini.",
    "// Next, validate the token.",
    "// This function\n// handles the body.",
  ].map((comment) => bad("narration", above(comment))),
});

const TEXT = "// Tenants keep the data of customers apart.";
const IMPORT = 'import { a } from "a";';

tester.run("no-file-header-comment", RULES.header, {
  valid: [
    good(above("// Parse body", "const body = parseBody();")),
    good(above(TEXT, IMPORT)),
    good(above("// app: the clock of the request.")),
    good(`${TEXT}\n\nconst a = b;`, INTERFACE),
    good(`${TEXT}\n\nconst a = b;`, `${SERVER}/foundation/crypto.ts`),
    good(`${TEXT}\n\nconst a = b;`, "/repo/apps/app/database/adapter.ts"),
  ],
  invalid: [
    bad("header", `${TEXT}\n\nconst a = b;`),
    bad("header", `${TEXT}\n\n${IMPORT}`),
    bad("header", "// Parse body\n\nconst body = parseBody();"),
    bad("header", `/* Copyright 2026 Example */\n${TEXT}\n\nconst a = b;`),
    bad("header", "// Checks the license key.\n\nconst a = b;"),
    bad("header", `${TEXT}\n\nconst a = b;`, `${SERVER}/business/tenants/roles.ts`),
    bad("header", `${TEXT}\n\nconst a = b;`, `${SERVER}/foundation/deep/crypto.ts`),
    bad("header", above("// app: the HTTP application.", IMPORT)),
    bad("header", above("// client: the router.", IMPORT)),
    bad("header", above("// business/storage: sessions in D1.", IMPORT)),
    bad("header", above("// rename.ts changes the name of a tenant.", IMPORT)),
  ],
});

tester.run("interface-opening", RULES.opening, {
  valid: [
    good(`${TEXT}\n\nconst a = b;`, INTERFACE),
    good(`/* Copyright 2026 Example */\n\n${TEXT}\n\n${IMPORT}`, INTERFACE),
    good("const a = b;"),
  ],
  invalid: [
    bad("missing", "const a = b;", INTERFACE),
    bad("missing", above(TEXT, IMPORT), INTERFACE),
    bad("missing", above(TEXT), INTERFACE),
    bad("missing", "/* Copyright 2026 Example */\n\nconst a = b;", INTERFACE),
    bad("missing", above(TEXT), `${SERVER}/foundation/crypto.ts`),
    bad("sentence", "// tenants\n\nconst a = b;", INTERFACE),
    bad("sentence", "// Tenants.\n\nconst a = b;", INTERFACE),
  ],
});

const THREE_LINES = "// The pool closes\n// idle sockets\n// after 30 s.";

tester.run("max-comment-lines", RULES.long, {
  valid: [
    good(above("// The pool closes idle\n// sockets after 30 s.")),
    good(above(THREE_LINES), INTERFACE),
    good(above("// -----\n// The pool closes idle\n// sockets after 30 s.\n// -----")),
    good("const a = 1; // one\nconst b = 2; // two\nconst c = 3; // three"),
  ],
  invalid: [
    THREE_LINES,
    "/*\n * The pool closes\n * idle sockets\n * after 30 s.\n */",
    "// The pool closes\n//\n// idle sockets\n//\n// after 30 s.",
    "// Copyright checks run before a file is saved.\n// Step 1: read the file.\n// Line 3.",
    `// oxlint-disable-next-line no-console\n${THREE_LINES}`,
  ].map((comment) => bad("long", above(comment))),
});

tester.run("no-process-comments", RULES.process, {
  valid: [
    "// S3 answers 503 under load.",
    "// P256 keys are 64 bytes.",
    "// R2 and D1 have no regions.",
    "// The date 2026-01-02 is a Friday.",
    "// The user must review the change first.",
    "// See https://example.com/(S1) for the format.",
    "// workerd issue #1234: the stream never closes.",
  ].map((comment) => good(above(comment))),
  invalid: [
    "// Closes S3",
    "// Closes S1: no secret in a log.",
    "// Fixes P7.",
    "// The claim ID is new each time (S3).",
    "// Finding S3: the claim ID.",
    "// S3",
    "// Ticket 01b adds Postgres.",
    "// Holds acceptance check 3.",
    "// The reviewer asked for this.",
    "// Found in the review\n// findings of the base.",
  ].map((comment) => bad("process", above(comment))),
});

// One title gives one report, whatever rule it is.
for (const [name, rule] of Object.entries(RULES)) {
  if (name === "section") continue;

  tester.run(`${name} leaves a numbered title to its own rule`, rule, {
    valid: [good(above("// Phase 1: the lock"))],
    invalid: [],
  });
}
