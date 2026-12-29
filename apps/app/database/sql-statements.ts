export interface SqlStatement {
  readonly text: string;
  // Without comments, string contents and quoted names, for checks that search for keywords.
  readonly code: string;
  // Only when that line holds nothing else.
  readonly above: string;
}

// A dollar inside a name starts no body, and a tag can hold any letter that is not ASCII.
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

const BODY =
  /^\s*create\s+(?:(?:or\s+replace\s+)?(?:function|procedure)\b[\s\S]*?\bbegin\s+atomic\b|(?:temp(?:orary)?\s+)?trigger\b[\s\S]*?\bbegin\b)([\s\S]*)$/iu;

// A semicolon inside a body does not end the statement. CASE has an END of its own.
const isInsideBody = (code: string): boolean => {
  const body = BODY.exec(code)?.[1];

  return body !== undefined && body.split(/\bend\b/iu).length <= body.split(/\bcase\b/iu).length;
};

const isDirectlyAbove = (sql: string, start: number, end: number): boolean =>
  sql.startsWith("--", start) &&
  /(?:^|\n)[ \t]*$/u.test(sql.slice(0, start)) &&
  /^\r?\n[ \t]*\S/u.test(sql.slice(end));

export const statementsOf = (sql: string): ReadonlyArray<SqlStatement> => {
  const statements: SqlStatement[] = [];
  let [start, position, code, above] = [0, 0, "", ""];

  const finish = (end: number) => {
    if (code.trim() !== "") {
      statements.push({ text: sql.slice(start, end).trim(), code: code.trim(), above });
    }

    [start, code, above] = [end + 1, "", ""];
  };

  for (const { 0: token, index } of sql.matchAll(TOKEN)) {
    code += sql.slice(position, index);
    position = index + token.length;

    if (token === ";" && !isInsideBody(code)) {
      finish(index);
    } else {
      if (code.trim() === "") {
        above = isDirectlyAbove(sql, index, position) ? token : "";
      }

      code += codeFor(token);
    }
  }

  code += sql.slice(position);
  finish(sql.length);

  return statements;
};
