// Splits a SQL file into its statements, to check them, and to run them one at a time where that is needed.

export interface SqlStatement {
  // As written, comments included.
  readonly text: string;
  // Comments, string contents and quoted names blanked, for checks that search for keywords.
  readonly code: string;
  readonly comments: ReadonlyArray<string>;
}

// Line comment, block comment, dollar-quoted body, string, quoted name. A dollar inside a name
// starts no body, and a tag can hold any letter that is not ASCII.
const TOKEN =
  /--[^\n\r]*|\/\*[\s\S]*?\*\/|(?<![\w$\u0080-\u{10ffff}])(\$(?:[A-Za-z_\u0080-\u{10ffff}][\w\u0080-\u{10ffff}]*)?\$)[\s\S]*?\1|'(?:[^']|'')*'|"(?:[^"]|"")*"|;/gu;

// Where the databases read a token in different ways, so that code could hide from the checks.
export const unclearTokens = (sql: string): ReadonlyArray<string> =>
  (sql.match(TOKEN) ?? []).filter((token) => /^(?:\/\*[\s\S]*\/\*|'[\s\S]*\\')/u.test(token));

const codeFor = (token: string): string => {
  if (token.startsWith("$")) {
    return token.replaceAll(";", " ");
  }

  return { "'": "''", '"': ' "" ', ";": ";" }[token.charAt(0)] ?? " ";
};

// A function body in standard SQL, or a SQLite trigger. Captures what follows its BEGIN.
const BODY =
  /^\s*create\s+(?:(?:or\s+replace\s+)?(?:function|procedure)\b[\s\S]*?\bbegin\s+atomic\b|(?:temp(?:orary)?\s+)?trigger\b[\s\S]*?\bbegin\b)([\s\S]*)$/iu;

// A semicolon inside a body does not end the statement. CASE has an END of its own.
const isInsideBody = (code: string): boolean => {
  const body = BODY.exec(code)?.[1];

  return body !== undefined && body.split(/\bend\b/iu).length <= body.split(/\bcase\b/iu).length;
};

export const statementsOf = (sql: string): ReadonlyArray<SqlStatement> => {
  const statements: SqlStatement[] = [];
  let [start, position, code] = [0, 0, ""];
  let comments: string[] = [];

  const finish = (end: number) => {
    if (code.trim() !== "") {
      statements.push({ text: sql.slice(start, end).trim(), code: code.trim(), comments });
    }

    [start, code, comments] = [end + 1, "", []];
  };

  for (const { 0: token, index } of sql.matchAll(TOKEN)) {
    code += sql.slice(position, index);
    position = index + token.length;

    if (token === ";" && !isInsideBody(code)) {
      finish(index);
    } else {
      code += codeFor(token);

      if (/^(?:--|\/\*)/u.test(token)) {
        comments.push(token);
      }
    }
  }

  code += sql.slice(position);
  finish(sql.length);

  return statements;
};
