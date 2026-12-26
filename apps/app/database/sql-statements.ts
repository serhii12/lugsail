// Splits a SQL file into its statements, for the drivers that run one statement at a time.

export interface SqlStatement {
  // As written, comments included.
  readonly text: string;
  // Comments and string contents blanked, for checks that search for keywords.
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

  return token.endsWith("'") ? "''" : " ";
};

// A BEGIN ATOMIC function body is not supported, because its inner semicolons look like ends.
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

    if (token === ";") {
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
