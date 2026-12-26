import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const IS_STRING = /^["']/u;

const READABLE = /[\p{L}\p{N}]/u;

// Two words that start with a capital, or a script without capitals. A key or a CSS value is not
// written like this.
const SENTENCE = /^\p{Lu}[\p{L}\p{N}'’]*,? \p{L}|\p{Lo}/u;

const VISIBLE_PROPS =
  /^(?:title|alt|placeholder|label|description|children|aria-(?:label|description|placeholder|roledescription|valuetext))$/u;

// A value that passes through one of these is still what the page shows.
const PASSES_THROUGH = new Set([
  "ConditionalExpression",
  "LogicalExpression",
  "ParenthesizedExpression",
  "TemplateLiteral",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
]);

const NOT_FOR_READERS = new Set([
  "NewExpression",
  "ImportDeclaration",
  "ImportExpression",
  "TSLiteralType",
]);

// The message of an error goes to the log.
const isErrorMessage = ({ parent }: ESTree.Node): boolean =>
  parent?.type === "CallExpression" && parent.callee.type === "Super";

const isVisibleProp = (node: ESTree.Node): boolean =>
  node.type === "JSXAttribute" &&
  node.name.type === "JSXIdentifier" &&
  VISIBLE_PROPS.test(node.name.name);

const isShown = (node: ESTree.Node): boolean => {
  const { parent } = node;

  if (parent === null) {
    return false;
  }

  if (parent.type === "JSXExpressionContainer") {
    return parent.parent.type === "JSXAttribute" ? isVisibleProp(parent.parent) : true;
  }

  const passes =
    PASSES_THROUGH.has(parent.type) ||
    (parent.type === "BinaryExpression" && parent.operator === "+");

  return isVisibleProp(parent) || (passes && isShown(parent));
};

export const noLiteralTextRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep the text that a person reads in the message files." },
    messages: {
      text: 'A person reads "{{text}}", and only messages/*.json may hold such text. Fix: add it to messages/en.json and show it with t("group.key").',
    },
  },
  createOnce(context) {
    const report = (node: ESTree.Node, text: string) =>
      context.report({ node, messageId: "text", data: { text: text.trim() } });

    const check = (node: ESTree.Node, text: string) => {
      const isSentence =
        SENTENCE.test(text) &&
        !NOT_FOR_READERS.has(node.parent?.type ?? "") &&
        !isErrorMessage(node);

      if (isSentence || (READABLE.test(text) && isShown(node))) {
        report(node, text);
      }
    };

    return {
      JSXText(node) {
        if (READABLE.test(node.value)) {
          report(node, node.value);
        }
      },
      Literal(node) {
        if (IS_STRING.test(node.raw ?? "")) {
          check(node, String(node.value));
        }
      },
      TemplateLiteral(node) {
        check(node, node.quasis.map(({ value }) => value.cooked ?? "").join("…"));
      },
    };
  },
});
