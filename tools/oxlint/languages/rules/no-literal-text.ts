import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

const READABLE = /\p{L}|\p{N}/u;

const VISIBLE_PROP =
  /^(?:title|alt|placeholder|label|description|children|aria-(?:label|description|placeholder|roledescription|valuetext))$/u;

const PASSES_ON =
  /^(?:(?:Array|Chain|Logical|Object|Parenthesized|TS\w+)Expression|JSXExpressionContainer|SpreadElement|TemplateLiteral)$/u;

// Their answer is not the text that they are called on.
const OTHER_ANSWER =
  /^(?:map|flatMap|some|every|search|includes|indexOf|length|startsWith|endsWith)$/u;

const SHOWS_ITS_VALUE = /^<input\b[^]*\stype=\{?["'`](?:button|reset|submit)["'`]/u;

// The name of a key, or the text of a string. Empty for a number.
const wordOf = (node: ESTree.Node): string => {
  switch (node.type) {
    case "Identifier":
    case "JSXIdentifier":
      return node.name;
    case "TemplateLiteral":
      return node.quasis.map(({ value }) => value.cooked ?? "").join("…");
    case "JSXText":
      return node.value;
    case "Literal":
      return /^["']/u.test(node.raw ?? "") ? String(node.value) : "";
    default:
      return "";
  }
};

// Whether a parent shows what it holds. `key` is where the text is in an object.
const passesOn = (node: ESTree.Node, parent: ESTree.Node, key: string): boolean => {
  switch (parent.type) {
    case "CallExpression":
      return node === parent.callee;
    case "ConditionalExpression":
      return node !== parent.test;
    case "BinaryExpression":
      return parent.operator === "+";
    case "Property":
      return node === parent.value;
    case "MemberExpression":
      return (
        node === parent.object &&
        (parent.computed || ["", wordOf(parent.property)].includes(key)) &&
        !OTHER_ANSWER.test(wordOf(parent.property))
      );
    default:
      return PASSES_ON.test(parent.type);
  }
};

const keyIn = (parent: ESTree.Node, key: string): string => {
  const below = parent.type === "MemberExpression" ? "" : key;

  return parent.type === "Property" ? wordOf(parent.key) : below;
};

const isShownByProp = (name: string, element: string): boolean =>
  name === "value" ? SHOWS_ITS_VALUE.test(element) : VISIBLE_PROP.test(name);

// Only later uses, so that following them always ends.
const usesOf = (declared: ESTree.Node, source: SourceCode): ReadonlyArray<ESTree.Node> =>
  (source.getDeclaredVariables?.(declared) ?? []).flatMap(({ references }) =>
    references.flatMap(({ identifier: use }) => (use.range[0] > declared.range[1] ? [use] : [])),
  );

const isShown = (node: ESTree.Node, source: SourceCode, key: string): boolean => {
  const parent = node.parent ?? node;

  switch (parent.type) {
    case "JSXElement":
    case "JSXFragment":
      return true;
    case "JSXAttribute":
      return isShownByProp(wordOf(parent.name), source.getText(parent.parent));
    case "JSXSpreadAttribute":
      return isShownByProp(key, source.getText(parent.parent));
    case "AssignmentExpression":
      return /^(?:\w+\.)?document\.title$/u.test(source.getText(parent.left));
    case "VariableDeclarator":
      return usesOf(parent, source).some((use) => isShown(use, source, key));
    default:
      return passesOn(node, parent, key) && isShown(parent, source, keyIn(parent, key));
  }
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
    const check = (node: ESTree.Node) => {
      const text = wordOf(node).trim();

      if (READABLE.test(text) && isShown(node, context.sourceCode, "")) {
        context.report({ node, messageId: "text", data: { text } });
      }
    };

    return { JSXText: check, Literal: check, TemplateLiteral: check };
  },
});
