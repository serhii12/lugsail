import { posix } from "node:path";

import { defineRule, eslintCompatPlugin, type ESTree } from "vite-plus/lint/plugins";

const FOUNDATION = "/src/server/foundation/";
const LANGUAGE = "/src/language/";
const BUSINESS = "/src/server/business/";

const HTTP_PATH = /\/src\/server\/(?:app|api)\//u;
const HTTP_PACKAGE = /^(?:hono|effect\/http|effect\/http-api)(?:\/|$)/u;

// Captures the folder that owns the private file: a feature, or the public pages.
const PRIVATE = /^(.*\/src\/(?:server\/business\/[^/]+|site))\/internal\//u;

const MAY_USE_PRIVATE = /\/(?:test\/|database\/.+\/composition\.ts$)/u;

// The entries of the server hand the platform's tracing to its one adapter.
const MAY_GIVE_TRACING = /\/(?:hosting\/cloudflare\/(?:e2e-)?entry\.ts$|test\/)/u;

// The packages of one host, and what not every host can: start a program, or load a file by its path.
const HOST_PACKAGE =
  /^(?:cloudflare:|@cloudflare\/|cf(?:\/|$)|@hono\/node-server|#hosting\/|(?:node:)?(?:child_process|module)$)/u;

const HOST_CODE = /\/hosting\/[^/]+\//u;

// Scripts and tests may load a file that they find. The folder of the app is in it, because a person can
// keep all their projects in a folder called test.
const MAY_COMPUTE = /\/apps\/[^/]+\/(?:scripts|test)\/|\/scripts\/init(?:\/|\.ts$)/u;

interface Import {
  readonly importer: string;
  readonly source: string;
  // Resolved, so `./../x` and `../x` are the same target.
  readonly target: string;
}

const leavesFoundation = ({ importer, source, target }: Import): boolean =>
  importer.includes(FOUNDATION) && /^[./#]/u.test(source) && !target.includes(FOUNDATION);

// The browser and the server both load it, so server code here would reach the browser.
const leavesLanguage = ({ importer, source, target }: Import): boolean =>
  importer.includes(LANGUAGE) &&
  /^[./#]/u.test(source) &&
  !target.includes(LANGUAGE) &&
  !target.endsWith(".json");

const bringsHttpToBusiness = ({ importer, source, target }: Import): boolean =>
  importer.includes(BUSINESS) && (HTTP_PATH.test(target) || HTTP_PACKAGE.test(source));

const reachesPrivateCode = ({ importer, target }: Import): boolean => {
  const owner = PRIVATE.exec(target)?.[1];

  return (
    owner !== undefined && !importer.startsWith(`${owner}/`) && !MAY_USE_PRIVATE.test(importer)
  );
};

const knowsHost = ({ importer, source, target }: Import): boolean =>
  importer.includes("/src/") && (HOST_PACKAGE.test(source) || HOST_CODE.test(target));

const START_JOB = /\/business\/jobs\/start\/([^/]+)\.ts$/u;

// Only a store of the same database can add a job in the same step as its change.
const startsJobElsewhere = ({ importer, target }: Import): boolean => {
  const database = START_JOB.exec(target)?.[1];

  return (
    database !== undefined &&
    !importer.endsWith(`/internal/stores/${database}.ts`) &&
    !importer.includes("/test/")
  );
};

const JOB_STORE = /\/business\/jobs\/store\.ts$/u;

// The runner, what purges its jobs, what wires them, the command of a person, the local modes and tests.
const MAY_USE_JOB_STORE =
  /\/(?:business\/(?:jobs|cleanup)\/|src\/server\/app\/(?:jobs|services)\.ts$|src\/server\/e2e\/|database\/[^/]+\/composition\.ts$|hosting\/operator\.ts$|test\/)/u;

// With the store, a feature could add a job after its change was saved, and lose it in a crash.
const takesJobStore = ({ importer, target }: Import): boolean =>
  JOB_STORE.test(target) && !MAY_USE_JOB_STORE.test(importer);

const OPERATOR = /\/business\/[^/]+\/operator\.ts$/u;
const OPERATOR_COMMAND = /\/hosting\/operator\.ts$/u;

// Not all of hosting/: the entries there answer requests, and src/ may import hosting/host.ts.
const MAY_OPERATE = /\/(?:hosting\/operator\.ts$|test\/(?!.*\/src\/))/u;

// What starts the command, and the adapters, which take its types.
const MAY_START_COMMAND =
  /\/(?:hosting\/(?:cloudflare\/operator|own-server\/main)\.ts$|(?:database|test)\/(?!.*\/src\/))/u;

// It acts on everyone and asks for no role, so no request may ever reach it.
const operates = ({ importer, target }: Import): boolean =>
  (OPERATOR.test(target) && !MAY_OPERATE.test(importer)) ||
  (OPERATOR_COMMAND.test(target) && !MAY_START_COMMAND.test(importer));

const CHECKS = [
  ["host", knowsHost],
  ["operator", operates],
  ["jobStore", takesJobStore],
  ["startJob", startsJobElsewhere],
  ["foundation", leavesFoundation],
  ["language", leavesLanguage],
  ["http", bringsHttpToBusiness],
  ["private", reachesPrivateCode],
] as const;

const resolve = (filename: string, source: string): Import => {
  const importer = filename.replaceAll("\\", "/");
  const target = source.startsWith(".") ? posix.join(posix.dirname(importer), source) : source;

  return { importer, source, target };
};

const takesTracing = (specifier: ESTree.ImportDeclaration["specifiers"][number]): boolean =>
  specifier.type !== "ImportSpecifier" ||
  (specifier.imported.type === "Identifier" && specifier.imported.name === "tracing");

const imports = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep the server layers apart." },
    messages: {
      host: "src/ runs on every host. Fix: ask for what you need through hosting/host.ts.",
      foundation: "foundation/ imports nothing from the project. Fix: pass the value in.",
      language: "language/ imports nothing from the client or the server. Fix: pass the value in.",
      jobStore:
        "A feature does not add jobs to the store itself. Fix: use startJob in the step of the change, and take the types from jobs.ts.",
      startJob:
        "Only a store of the same database adds a job. Fix: call it in the step that makes the change.",
      operator:
        "Only a command that a person starts in a terminal may do this. Fix: keep it in hosting/, and never call it from the app.",
      http: "business/ must not import HTTP code. Fix: move the HTTP part to app/.",
      tracing: "Only the server entry takes Cloudflare's tracing. Fix: use Effect.withSpan.",
      backticks: "No import rule can read a path in backticks. Fix: write it as a plain string.",
      computed: "No import rule can read a path that is computed. Fix: write it as a plain string.",
      glob: "No import rule can read what import.meta.glob finds. Fix: import each file by its path.",
      private:
        "Only the composition file and tests may use internal/. Fix: use the feature's interface.",
    },
  },
  createOnce(context) {
    const mayCompute = () => MAY_COMPUTE.test(context.filename.replaceAll("\\", "/"));

    const check = (node: ESTree.Node, source: string) => {
      const found = resolve(context.filename, source);
      const messageId = CHECKS.find(([, isViolation]) => isViolation(found))?.[0];

      if (messageId !== undefined) {
        context.report({ node, messageId });
      }

      return messageId !== undefined;
    };

    return {
      ImportDeclaration: ({ source, specifiers }) => {
        const isReported = check(source, source.value);

        if (
          !isReported &&
          source.value === "cloudflare:workers" &&
          !MAY_GIVE_TRACING.test(context.filename.replaceAll("\\", "/")) &&
          specifiers.some(takesTracing)
        ) {
          context.report({ node: source, messageId: "tracing" });
        }
      },
      ExportAllDeclaration: ({ source }) => void check(source, source.value),
      TSImportType: ({ source }) => void check(source, source.value),
      ExportNamedDeclaration: ({ source }) => {
        if (source !== null) {
          check(source, source.value);
        }
      },
      ImportExpression: ({ source }) => {
        if (source.type === "Literal") {
          check(source, String(source.value));
        } else if (source.type === "TemplateLiteral" && source.expressions.length === 0) {
          context.report({ node: source, messageId: "backticks" });
        } else if (!mayCompute()) {
          context.report({ node: source, messageId: "computed" });
        }
      },
      MemberExpression: (node) => {
        if (
          node.object.type === "MetaProperty" &&
          /\bglob\b/u.test(context.sourceCode.getText(node.property)) &&
          !mayCompute()
        ) {
          context.report({ node, messageId: "glob" });
        }
      },
    };
  },
});

// These count an emoji as two. At least one is the same in both counts.
const COUNTS_UNITS = /\bis(?:MaxLength|BetweenLength|MinLength(?!\(1\)))\b/u;

const LIST = /^Schema\.(?:NonEmpty)?Array\(/u;

const textLength = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Count the characters of a text as the published schema does." },
    messages: {
      units:
        "This counts an emoji as two characters, and the published schema as one. Fix: use Schema.isMaxCodePoints, isMinCodePoints or isBetweenCodePoints. For a list, call .check on Schema.Array(...) itself.",
    },
  },
  createOnce(context) {
    const textOf = (node: ESTree.Node) => context.sourceCode.getText(node);

    return {
      CallExpression: ({ callee, arguments: checks }) => {
        if (
          callee.type === "MemberExpression" &&
          textOf(callee.property) === "check" &&
          !LIST.test(textOf(callee.object))
        ) {
          for (const node of checks.filter((each) => COUNTS_UNITS.test(textOf(each)))) {
            context.report({ node, messageId: "units" });
          }
        }
      },
    };
  },
});

export default eslintCompatPlugin({
  meta: { name: "layers" },
  rules: { imports, "text-length": textLength },
});
