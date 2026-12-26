// Splits a SQL file into its statements, for the drivers that run one statement at a time.

export interface SqlStatement {
  // As written, comments included.
  readonly text: string;
  // Comments, string contents and quoted names blanked, for checks that search for keywords.
  readonly code: string;
  readonly comments: ReadonlyArray<string>;
}

// In order: line comment, block comment, dollar-quoted body, escape string, string, quoted name.
const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?\*\/|(\$\w*\$)[\s\S]*?\1|\bE'(?:[^'\\]|\\.|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|;/giu;

const codeFor = (token: string): string => {
  if (token.startsWith("$")) {
    return token;
  }

  if (token.endsWith("'")) {
    return "''";
  }

  if (token === ";") {
    return token;
  }

  return token.startsWith('"') ? ' "" ' : " ";
};

// A function body in standard SQL, or a SQLite trigger. Captures what follows its BEGIN.
const BODY =
  /^\s*create\s+(?:(?:or\s+replace\s+)?(?:function|procedure)\b[\s\S]*?\bbegin\s+atomic\b|(?:temp(?:orary)?\s+)?trigger\b[\s\S]*?\bbegin\b)([\s\S]*)$/iu;

const countOf = (pattern: RegExp, text: string): number => [...text.matchAll(pattern)].length;

// A semicolon inside a body does not end the statement. CASE has an END of its own.
const isInsideBody = (code: string): boolean => {
  const body = BODY.exec(code)?.[1];

  return body !== undefined && 1 + countOf(/\bcase\b/giu, body) - countOf(/\bend\b/giu, body) > 0;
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

  for (const match of sql.matchAll(TOKEN)) {
    const [token] = match;

    code += sql.slice(position, match.index);
    position = match.index + token.length;

    if (token === ";" && !isInsideBody(code)) {
      finish(match.index);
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
