import languages from "../../../../tools/oxlint/languages/index.ts";
import { ruleTester } from "./rule-tester.ts";

const languageOptions = { parserOptions: { lang: "tsx" as const } };
const good = (code: string) => ({ code, languageOptions });

const bad = (messageId: string, code: string) => ({
  code,
  languageOptions,
  errors: [{ messageId }],
});

const tester = ruleTester();

const text = (code: string) => bad("text", code);

tester.run("languages/no-literal-text", languages.rules["no-literal-text"]!, {
  valid: [
    good('<Title>{t("title")}</Title>'),
    good('<a href="/home" {...stylex.props(layout.link)}>{t("go")}</a>'),
    good('<p>{isOpen ? t("open") : null}</p>'),
    good('<button type="submit" name="send" role="switch" />'),
    good('<input aria-label={t("email")} title="" />'),
    good("<p>{first} · {second}</p>"),
    good("<p>{' '}</p>"),
    good('<img alt="" src={url} />'),
    good("<p>{`${first}/${second}`}</p>"),
    good('throw new Error("The page must contain a root");'),
    good('class Lost extends Error { constructor() { super("The page was lost"); } }'),
    good("<p>{count + 1}</p>"),
    good('import { a } from "./Some File.ts";'),
    good('const shadow = "0 1px 3px hsl(214deg 40% 12%)";'),
    good('const family = "-apple-system, Segoe UI, sans-serif";'),
    good('const key = "Content-Type";'),
    good('type Label = "Sign in now";'),
  ],
  invalid: [
    text("<p>Hello</p>"),
    text("<p>24/7</p>"),
    text("<p>こんにちは</p>"),
    text('<p>{"yes"}</p>'),
    text("<p>{`Hi ${name}`}</p>"),
    text('<p>{isOpen ? "open" : t("closed")}</p>'),
    text('<p>{isOpen && "open"}</p>'),
    text('<p>{name ?? "nobody"}</p>'),
    text('<p>{"by " + name}</p>'),
    text('<p>{"yes" as string}</p>'),
    text('<input aria-label="Email" />'),
    text('<input placeholder={"Email"} />'),
    text('<img alt={isOpen ? "open" : ""} />'),
    text('<a title="Home" />'),
    text('<Field label="Email" />'),
    text("<Field description={`Hi ${name}`} />"),
    text('<Card children="Hello" />'),
    text('const MESSAGES = { expired: "Your sign-in took too long." };'),
    text('const title = "Page not found";'),
    text('document.title = "Home page";'),
    text("const greeting = `Hello there ${name}`;"),
  ],
});

const physical = (code: string) => bad("physical", code);
const style = (body: string) => `const styles = stylex.create({ box: { ${body} } });`;

tester.run("languages/no-physical-direction", languages.rules["no-physical-direction"]!, {
  valid: [
    good(
      style('paddingInlineStart: 1, marginInlineEnd: 2, insetInlineStart: 0, textAlign: "start"'),
    ),
    good(style("paddingTop: 1, borderBottomWidth: 1")),
    good(style('backgroundPosition: "left"')),
    good("const pane = { left: 1, right: 2 };"),
    good('const side = "left";'),
  ],
  invalid: [
    physical(style("paddingLeft: 1")),
    physical(style("marginRight: 1")),
    physical(style("left: 0")),
    physical(style('"right": 0')),
    physical(style("borderLeftWidth: 1")),
    physical(style("borderTopRightRadius: 1")),
    physical(style("scrollMarginLeft: 1")),
    physical(style('textAlign: "right"')),
    physical(style('textAlign: { default: "start", ":hover": "left" }')),
    physical(style('float: "left"')),
    physical("const move = stylex.keyframes({ from: { left: 0 } });"),
    physical('const styles = create({ box: { textAlign: "left" } });'),
  ],
});
