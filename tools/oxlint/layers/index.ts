import { posix } from "node:path";

import { defineRule, eslintCompatPlugin, type ESTree } from "vite-plus/lint/plugins";

const FOUNDATION = "/src/server/foundation/";
const BUSINESS = "/src/server/business/";

const HTTP_PATH = /\/src\/server\/(?:app|api)\//u;
const HTTP_PACKAGE = /^(?:hono|effect\/http|effect\/http-api)(?:\/|$)/u;

// Captures the feature folder that owns the private file.
const PRIVATE = /^(.*\/src\/server\/business\/[^/]+)\/stores\//u;

const MAY_USE_PRIVATE =
  /\/(?:test\/|src\/server\/app\/run-effect\.ts$|src\/server\/e2e\/entry\.ts$)/u;

interface Import {
  readonly importer: string;
  readonly source: string;
  // Resolved, so `./../x` and `../x` are the same target.
  readonly target: string;
}

const leavesFoundation = ({ importer, source, target }: Import): boolean =>
  importer.includes(FOUNDATION) && /^[./#]/u.test(source) && !target.includes(FOUNDATION);

const bringsHttpToBusiness = ({ importer, source, target }: Import): boolean =>
  importer.includes(BUSINESS) && (HTTP_PATH.test(target) || HTTP_PACKAGE.test(source));

const reachesPrivateCode = ({ importer, target }: Import): boolean => {
  const owner = PRIVATE.exec(target)?.[1];

  return (
    owner !== undefined && !importer.startsWith(`${owner}/`) && !MAY_USE_PRIVATE.test(importer)
  );
};

const CHECKS = [
  ["foundation", leavesFoundation],
  ["http", bringsHttpToBusiness],
  ["private", reachesPrivateCode],
] as const;

const resolve = (filename: string, source: string): Import => {
  const importer = filename.replaceAll("\\", "/");
  const target = source.startsWith(".") ? posix.join(posix.dirname(importer), source) : source;

  return { importer, source, target };
};

const imports = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep the server layers apart." },
    messages: {
      foundation: "foundation/ imports nothing from the project. Fix: pass the value in.",
      http: "business/ must not import HTTP code. Fix: move the HTTP part to app/.",
      private:
        "Only the composition file and tests pick a store. Fix: use the feature's interface.",
    },
  },
  createOnce(context) {
    const check = (node: ESTree.Node, source: string) => {
      const found = resolve(context.filename, source);
      const messageId = CHECKS.find(([, isViolation]) => isViolation(found))?.[0];

      if (messageId !== undefined) {
        context.report({ node, messageId });
      }
    };

    return {
      ImportDeclaration: ({ source }) => check(source, source.value),
      ExportAllDeclaration: ({ source }) => check(source, source.value),
      TSImportType: ({ source }) => check(source, source.value),
      ExportNamedDeclaration: ({ source }) => {
        if (source !== null) {
          check(source, source.value);
        }
      },
      ImportExpression: ({ source }) => {
        if (source.type === "Literal") {
          check(source, String(source.value));
        }
      },
    };
  },
});

export default eslintCompatPlugin({ meta: { name: "layers" }, rules: { imports } });
