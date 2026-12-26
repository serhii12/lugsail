import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const PHYSICAL_NAME =
  /^(?:left|right|(?:margin|padding|scrollMargin|scrollPadding)(?:Left|Right)|border(?:Top|Bottom)?(?:Left|Right)(?:Color|Radius|Style|Width)?)$/u;

// The properties that also take start and end.
const TAKES_START_AND_END =
  /^(?:textAlign|textAlignLast|float|clear|justify(?:Content|Items|Self))$/u;

const STYLE_CALLS = /^(?:create|createTheme|keyframes)$/u;

interface Named {
  readonly key: ESTree.Node;
  readonly computed: boolean;
}

const nameOf = ({ key, computed }: Named): string => {
  if (key.type === "Identifier") {
    return computed ? "" : key.name;
  }

  return key.type === "Literal" ? String(key.value) : "";
};

const isStyleCall = (node: ESTree.Node): boolean => {
  if (node.type !== "CallExpression") {
    return false;
  }

  const { callee } = node;
  const called = callee.type === "MemberExpression" ? callee.property : callee;

  return called.type === "Identifier" && STYLE_CALLS.test(called.name);
};

const ancestorsOf = (node: ESTree.Node): ReadonlyArray<ESTree.Node> =>
  node.parent === null ? [] : [node.parent, ...ancestorsOf(node.parent)];

export const noPhysicalDirectionRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Write styles that mirror in a right-to-left language." },
    messages: {
      physical:
        '"{{name}}" stays on one side when the page is mirrored. Fix: use start and end, such as paddingInlineStart, insetInlineEnd or textAlign: "start".',
    },
  },
  createOnce(context) {
    const report = (node: ESTree.Node, name: string) => {
      if (ancestorsOf(node).some(isStyleCall)) {
        context.report({ node, messageId: "physical", data: { name } });
      }
    };

    return {
      Property(node) {
        if (node.parent.type === "ObjectExpression" && PHYSICAL_NAME.test(nameOf(node))) {
          report(node, nameOf(node));
        }
      },
      Literal(node) {
        const takesBoth = ancestorsOf(node).some(
          (above) => above.type === "Property" && TAKES_START_AND_END.test(nameOf(above)),
        );

        if ((node.value === "left" || node.value === "right") && takesBoth) {
          report(node, node.value);
        }
      },
    };
  },
});
