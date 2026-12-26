import languages from "../../../../tools/oxlint/languages/index.ts";
import { ruleTester } from "./rule-tester.ts";

const languageOptions = { parserOptions: { lang: "tsx" as const } };

const good = (code: string) => ({ code, languageOptions });

const bad = (messageId: string) => (code: string) => ({
  code,
  languageOptions,
  errors: [{ messageId }],
});

const tester = ruleTester();

tester.run("languages/no-literal-text", languages.rules["no-literal-text"]!, {
  valid: [
    'performance.mark("Page loaded");',
    '<p className="Big Box">{t("home.title")} · {s === "Not Found" ? a : b}</p>',
    'const KEYS = ["home"]; <p>{KEYS.map((key) => t(key))}</p>;',
    'const ITEM = { id: "row one", count: 1 }; <p>{ITEM.count}</p>;',
    '<input type="text" value="Ana" />',
  ].map(good),
  invalid: [
    "<p>Hello</p>",
    '<p>{["hello"].join()}</p>',
    '<p>{a ? "open" : (b ?? c)}</p>',
    '<p>{a && "by " + name}</p>',
    "<p>{`hi ${name}`}</p>",
    '<input aria-label="Email" />',
    '<button {...{ "aria-label": "Close" }} />',
    '<input type="submit" value="Save" />',
    'document.title = "Checkout";',
    'const TEXTS = { a: "Checkout" } as const; const all = TEXTS; <p>{all[key]}</p>;',
  ].map(bad("text")),
});
