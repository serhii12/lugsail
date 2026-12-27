import { type SqlStatement, statementsOf } from "../database/sql-statements.ts";

// The patterns read code in lower case with single spaces, where "" is a quoted name and '' a string.
const NAME = String.raw`(?:""|[a-z_][a-z0-9_$]*(?![a-z0-9_$]))`;
const NAMES = String.raw`${NAME}(?: ?, ?${NAME})*`;
const TABLE = String.raw`(${NAME}(?: ?\. ?${NAME})?(?! ?\.))`;
const NOT_THERE = "(?:if not exists )?";

const matching = (pattern: string): RegExp => new RegExp(`^${pattern}$`, "u");

const TEXT = String.raw`(?:text|(?:varchar|char|character varying|character)(?: ?\( ?\d+ ?\))?)`;
const TIME = String.raw`(?:timestamptz|(?:timestamp|time)(?: ?\( ?\d ?\))?(?: with(?:out)? time zone)?|date|interval)`;
const WHOLE = "(?:smallint|integer|int|bigint)";
const DECIMAL = String.raw`(?:real|double precision|(?:numeric|decimal)(?: ?\( ?\d+(?: ?, ?\d+)? ?\))?)`;
const OTHER = "(?:uuid|jsonb?|bytea)";
const LISTS = String.raw`(?:${TEXT}|${TIME}|${WHOLE}|${DECIMAL}|${OTHER}|boolean)(?: ?\[ ?\])+`;
const STRING = String.raw`''(?: ?:: ?(?:${LISTS}|${TEXT}|${TIME}|${OTHER}))?`;

// Each type with the constants that it can hold. A database may take a wrong one here, and then refuse
// each insert that leaves the column out.
const COLUMN_TYPES = [
  [`(?:${TEXT}|${TIME}|${OTHER}|${LISTS})`, STRING],
  [WHOLE, String.raw`-?\d{1,18}`],
  [DECIMAL, String.raw`-?\d{1,18}(?:\.\d+)?`],
  ["boolean", "(?:true|false)"],
] as const;

const NEW_COLUMN = [
  matching(`add (?:column )?${NOT_THERE}${NAME} blob`),
  ...COLUMN_TYPES.map(([type, value]) =>
    matching(
      `add (?:column )?${NOT_THERE}${NAME} ${type}(?: collate ${NAME})?(?:(?: not null)? default ${value}| default ${value} not null)?`,
    ),
  ),
];

const SAFE_ACTIONS = [...NEW_COLUMN, matching(`alter (?:column )?${NAME} drop not null`)];

// Nobody uses a new table yet.
const ACTION_ON_NEW = /^(?:add|alter|validate|(?:enable|force) row level security$)/u;

const ALTER_TABLE = matching(`alter table (?:if exists )?(?:only )?${TABLE} (.+)`);

const VALIDATE = matching(
  `alter table (?:if exists )?(?:only )?${TABLE} validate constraint ${NAME}`,
);

const CREATE_TABLE = matching(
  String.raw`create (?:unlogged )?table (if not exists )?${TABLE} ?\((?!.*\b(?:inherits|partition|select|execute)\b).*\)(?:,? ?(?:strict|without rowid))*`,
);

const INDEX = `index ${NOT_THERE}(?:${NAME} )?on (?:only )?${TABLE}`;
const EVENT = `(?:insert|delete|update(?: of ${NAMES})?)`;
const VALUE = String.raw`(?:''|-?\d+(?:\.\d+)?|true|false|null)`;
const ROW = String.raw`\( ?${VALUE}(?: ?, ?${VALUE})* ?\)`;
const RIGHT = String.raw`(?:select|insert|update|delete)(?: ?\( ?${NAMES} ?\))?`;

const SAFE = [
  matching(`comment on .+ is (?:''|null)`),
  matching(`grant ${RIGHT}(?: ?, ?${RIGHT})* on (?:table )?${TABLE} to ${NAMES}`),
  // Only with a body that is readable here and changes no table or right.
  matching(
    String.raw`create function (?!.*\b(?:alter|create|drop|truncate|grant|revoke|execute|call)\b).+ (?:as \$.*|begin atomic .*)`,
  ),
];

const SAFE_ON_NEW = [
  matching(`create (?:unique )?${INDEX}(?![a-z0-9_$]).*`),
  matching(
    `create (?:constraint )?trigger ${NOT_THERE}${NAME} (?:before|after) ${EVENT}(?: or ${EVENT})* on ${TABLE} .+`,
  ),
  matching(`create policy ${NAME} on ${TABLE} .+`),
  matching(String.raw`insert into ${TABLE}(?: ?\( ?${NAMES} ?\))? values ?${ROW}(?: ?, ?${ROW})*`),
];

// A backtick, or a bracket that is not of an array, can quote a name and so hide code from the patterns.
const HIDES_CODE = /`|(?<!\barray)\[(?! ?\])/u;

const normal = (code: string): string =>
  code
    .replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase())
    .replaceAll(/\s+/gu, " ")
    .trim();

// Splits at the commas that no parenthesis holds.
const partsOf = (code: string): ReadonlyArray<string> => {
  const parts: string[] = [];
  let [depth, start] = [0, 0];

  for (const { 0: mark, index } of code.matchAll(/[(),]/gu)) {
    if (mark === "," && depth === 0) {
      parts.push(code.slice(start, index).trim());
      start = index + 1;
    } else if (mark !== ",") {
      depth += mark === "(" ? 1 : -1;
    }
  }

  return [...parts, code.slice(start).trim()];
};

// A quoted name is blank here, so it never counts as a table of this file.
const nameOf = (table = ""): string => (table.includes('"') ? "" : table.replaceAll(" ", ""));

const isSafeAlter = (code: string, created: ReadonlySet<string>): boolean => {
  const [, table, actions = ""] = ALTER_TABLE.exec(code) ?? [];

  if (table === undefined) {
    return false;
  }

  return partsOf(actions).every((action) =>
    created.has(nameOf(table))
      ? ACTION_ON_NEW.test(action)
      : SAFE_ACTIONS.some((pattern) => pattern.test(action)),
  );
};

// The start of a part that gives a column its type. The lookaheads keep COLUMN and CONSTRAINT from being
// read as the name, or a column that is called timestamp would be refused.
const ADDS = `add (?:column )?${NOT_THERE}(?!(?:column|constraint) )${NAME} ?`;
const CHANGES = `alter (?:column )?(?!column )${NAME} (?:set data )?type `;
const TYPED_IN_ALTER = new RegExp(`^(?:${ADDS}|${CHANGES})`, "u");
const TYPED_IN_CREATE = new RegExp(`^(?!constraint )${NAME} ?`, "u");

const CREATE_COLUMNS = /^create (?:[a-z]+ )*table [^(]+\((.*)\)/u;

// What stands after the name of each column that the statement adds or changes.
const columnTypesIn = (code: string): ReadonlyArray<string> => {
  const [, columns] = CREATE_COLUMNS.exec(code) ?? [];
  const [, , actions = ""] = ALTER_TABLE.exec(code) ?? [];
  const start = columns === undefined ? TYPED_IN_ALTER : TYPED_IN_CREATE;

  return partsOf(columns ?? actions).flatMap((part) => {
    const [found] = start.exec(part) ?? [];

    return found === undefined ? [] : [part.slice(found.length)];
  });
};

const isSafe = (code: string, created: ReadonlySet<string>): boolean =>
  !HIDES_CODE.test(code) &&
  (CREATE_TABLE.test(code) ||
    SAFE.some((pattern) => pattern.test(code)) ||
    SAFE_ON_NEW.some((pattern) => created.has(nameOf(pattern.exec(code)?.[1]))) ||
    isSafeAlter(code, created));

const BODY = /(\$\w*\$)[\s\S]*?\bbegin\b([\s\S]*)\1/iu;

// What one excuse would cover. A DO block that cannot be read covers nothing.
const actionsIn = (code: string, text: string): number => {
  if (/^do\b/u.test(code)) {
    return statementsOf(BODY.exec(text)?.[2] ?? "")
      .filter((inner) => !/^(?:end|exception)\b/iu.test(inner.code))
      .reduce((sum, inner) => sum + actionsIn(normal(inner.code), inner.text), 0);
  }

  return /^(?:alter|drop|truncate) /u.test(code) ? partsOf(code).length : 1;
};

const ALLOWED = /^--\s*allow:.*[\p{L}\p{N}]/u;

const NOT_KNOWN =
  "This is not on the list of what is safe for the release that still runs during the deploy.";

// The first that fits. They only explain: a statement that fits none is refused too.
const REASONS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^(?:drop|truncate|delete) |^alter .* (?:drop|rename|type) /u,
    "Migrations only add. Change or remove in a later release, after no code uses the old form.",
  ],
  [
    / validate constraint /u,
    "This reads the whole table. Give it a file of its own, so that no lock of another statement waits for it.",
  ],
  [
    / set not null/u,
    "The running release may still write null. First release code that always writes a value, and fill the old rows. If the database knows NOT VALID, then add CHECK (... IS NOT NULL) NOT VALID, run VALIDATE CONSTRAINT in a later release, and SET NOT NULL after that.",
  ],
  [
    /\b(?:unique|primary key|exclude)\b/u,
    "The running release may still write the same value two times. First release code that does not.",
  ],
  [
    / add .*\b(?:check|references)\b/u,
    "The running release does not know this rule, and may write what it refuses. Add the column alone. Then add the constraint with NOT VALID, if the database knows that, and run VALIDATE CONSTRAINT in a later release.",
  ],
  [
    /^alter table .* add /u,
    "A new column must have a common type, and either no constraint or NOT NULL with a plain constant as its default. The running release does not write it.",
  ],
  [
    /^create (?:unique )?index /u,
    "Building an index stops the writes to its table. On a big table, build it by hand first, and add it here with IF NOT EXISTS and a reason.",
  ],
  [/^do\b/u, "The rules do not read a DO block. Write its statements without it."],
];

const problemWith = (
  { text, above }: SqlStatement,
  code: string,
  why: string,
): string | undefined => {
  if (actionsIn(code, text) !== 1) {
    return `${text}: ${why} No excuse covers more than one thing, or a DO block that cannot be read. Split it, one statement each.`;
  }

  return ALLOWED.test(above)
    ? undefined
    : `${text}: ${why} If it is safe, put \`-- allow: <reason>\` on the line directly above it.`;
};

// Types that a database has and a new column should not, each with what to use instead.
export type RefusedTypes = ReadonlyArray<readonly [type: RegExp, instead: string]>;

// Old code still runs while a deploy rolls out. So a statement passes only when it has a shape that cannot
// break that code or make it wait, or when a person gives a reason for that one statement.
export const migrationProblems = (
  sql: string,
  refusedTypes: RefusedTypes = [],
): ReadonlyArray<string> => {
  if (/\r(?!\n)/u.test(sql)) {
    return ["A line ends with a carriage return alone, which can hide code. Use line feeds."];
  }

  const statements = statementsOf(sql).map((statement) => ({
    statement,
    code: normal(statement.code),
  }));

  if (statements.every(({ code }) => VALIDATE.test(code))) {
    return [];
  }

  const created = new Set<string>();

  return statements.flatMap(({ statement, code }) => {
    const types = columnTypesIn(code);

    const whys = [
      ...(isSafe(code, created)
        ? []
        : [REASONS.find(([pattern]) => pattern.test(code))?.[1] ?? NOT_KNOWN]),
      ...refusedTypes.flatMap(([type, instead]) =>
        types.some((written) => type.test(written)) ? [instead] : [],
      ),
    ];

    const problem = whys.length === 0 ? undefined : problemWith(statement, code, whys.join(" "));
    const [, isOld, table] = CREATE_TABLE.exec(code) ?? [];

    if (isOld === undefined && nameOf(table) !== "") {
      created.add(nameOf(table));
    }

    return problem === undefined ? [] : [problem];
  });
};
