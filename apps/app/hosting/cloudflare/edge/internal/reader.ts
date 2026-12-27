import type { EdgeRequest, EdgeRule, Fate } from "../../edge.ts";

type Literal = string | number;

type Value = (request: EdgeRequest) => Literal;

type Test = (request: EdgeRequest) => boolean;

const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");

  // A dot at the start makes a hidden file, not an extension.
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

const VALUES: ReadonlyMap<string, Value> = new Map<string, Value>([
  ["http.host", ({ host }) => host],
  ["http.request.uri.path", ({ path }) => path],
  ["http.request.uri.path.extension", ({ path }) => extensionOf(path)],
  ["http.request.uri.query", ({ query = "" }) => query],
  ["http.user_agent", ({ userAgent = "" }) => userAgent],
  ["ip.src.country", ({ country = "" }) => country],
  ["ip.src.asnum", ({ network = 0 }) => network],
]);

const TESTS: ReadonlyMap<string, Test> = new Map<string, Test>([
  ["cf.client.bot", ({ knownBot = false }) => knownBot],
]);

const FUNCTIONS: ReadonlyMap<string, (text: string, part: string) => boolean> = new Map([
  ["starts_with", (text: string, part: string) => text.startsWith(part)],
  ["ends_with", (text: string, part: string) => text.endsWith(part)],
]);

const COMPARISONS: ReadonlyMap<string, (found: Literal, wanted: Literal) => boolean> = new Map([
  ["eq", (found: Literal, wanted: Literal) => found === wanted],
  ["ne", (found: Literal, wanted: Literal) => found !== wanted],
  ["contains", (found: Literal, wanted: Literal) => String(found).includes(String(wanted))],
]);

// The last part takes any other sign, so that it is refused and not skipped.
const TOKEN = /"(?:[^"\\]|\\["\\])*"|[\w.]+|\S/gu;

class NotRead extends Error {
  override readonly name = "NotRead";
  readonly word: string;

  constructor(word: string) {
    super(`The reader does not know "${word}".`);
    this.word = word;
  }
}

// Each method reads one level of the grammar. `not` binds first, then `and`, then `or`.
class Expression {
  readonly #tokens: ReadonlyArray<string>;
  #at = 0;

  constructor(text: string) {
    this.#tokens = text.match(TOKEN) ?? [];
  }

  read(): Test {
    const test = this.#either();

    if (this.#at < this.#tokens.length) {
      throw new NotRead(this.#take());
    }

    return test;
  }

  #take(): string {
    const token = this.#tokens[this.#at] ?? "";

    this.#at += 1;

    return token;
  }

  #takes(token: string): boolean {
    const isNext = this.#tokens[this.#at] === token;

    this.#at += isNext ? 1 : 0;

    return isNext;
  }

  #expect(token: string): void {
    if (!this.#takes(token)) {
      throw new NotRead(this.#take());
    }
  }

  #either(): Test {
    const tests = [this.#all()];

    while (this.#takes("or")) {
      tests.push(this.#all());
    }

    return (request) => tests.some((test) => test(request));
  }

  #all(): Test {
    const tests = [this.#one()];

    while (this.#takes("and")) {
      tests.push(this.#one());
    }

    return (request) => tests.every((test) => test(request));
  }

  #one(): Test {
    if (this.#takes("not")) {
      const test = this.#one();

      return (request) => !test(request);
    }

    if (this.#takes("(")) {
      const test = this.#either();

      this.#expect(")");

      return test;
    }

    return this.#comparison();
  }

  #comparison(): Test {
    const word = this.#take();
    const call = FUNCTIONS.get(word);

    if (call !== undefined) {
      return this.#call(call);
    }

    return TESTS.get(word) ?? this.#compare(this.#value(word));
  }

  #call(call: (text: string, part: string) => boolean): Test {
    this.#expect("(");

    const value = this.#value(this.#take());

    this.#expect(",");

    const part = String(this.#literal());

    this.#expect(")");

    return (request) => call(String(value(request)), part);
  }

  #value(word: string): Value {
    if (word === "lower") {
      this.#expect("(");

      const inner = this.#value(this.#take());

      this.#expect(")");

      return (request) => String(inner(request)).toLowerCase();
    }

    const value = VALUES.get(word);

    if (value === undefined) {
      throw new NotRead(word);
    }

    return value;
  }

  #compare(value: Value): Test {
    if (this.#takes("in")) {
      const wanted = this.#set();

      return (request) => wanted.has(value(request));
    }

    const word = this.#take();
    const compare = COMPARISONS.get(word);

    if (compare === undefined) {
      throw new NotRead(word);
    }

    const wanted = this.#literal();

    return (request) => compare(value(request), wanted);
  }

  #set(): ReadonlySet<Literal> {
    const found = new Set<Literal>();

    this.#expect("{");

    while (!this.#takes("}")) {
      found.add(this.#literal());
    }

    return found;
  }

  #literal(): Literal {
    const token = this.#take();

    if (/^\d+$/u.test(token)) {
      return Number(token);
    }

    if (!/^".*"$/su.test(token)) {
      throw new NotRead(token);
    }

    return token.slice(1, -1).replaceAll(/\\(["\\])/gu, "$1");
  }
}

const matches = ({ when }: EdgeRule, request: EdgeRequest): boolean | NotRead => {
  try {
    return new Expression(when).read()(request);
  } catch (error) {
    if (error instanceof NotRead) {
      return error;
    }

    throw error;
  }
};

const ENDS = { block: "blocked", challenge: "challenged" } as const;

// What the rules do with one request. The first one that blocks or challenges it decides.
export const fateOf = (rules: ReadonlyArray<EdgeRule>, request: EdgeRequest): Fate => {
  let browserCheck = true;

  for (const rule of rules) {
    const found = matches(rule, request);

    if (found instanceof NotRead) {
      return { kind: "not-read", by: rule.ref, word: found.word };
    }

    if (found && rule.kind !== "skip-browser-check") {
      return { kind: ENDS[rule.kind], by: rule.ref };
    }

    browserCheck &&= !found;
  }

  return { kind: "passes", browserCheck };
};
