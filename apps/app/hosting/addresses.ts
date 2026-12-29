export type Place =
  | { readonly status: 200 | 404; readonly name: string }
  | { readonly status: 307; readonly location: string };

export const isHostname = (value: string): boolean =>
  URL.canParse(`https://${value}`) && new URL(`https://${value}`).hostname === value.toLowerCase();

type Names = Pick<ReadonlySet<string>, "has">;

const HOLES = new Map([["*", ".*"]]);

const matcherFor = (pattern: string): RegExp => {
  const parts = pattern
    .split(/(:\w+|\*)/u)
    .map((part) => (part.startsWith(":") ? "[^/]+" : (HOLES.get(part) ?? RegExp.escape(part))));

  return new RegExp(`^${parts.join("")}$`, "u");
};

export const matcherOf = (patterns: ReadonlyArray<string>): ((address: string) => boolean) => {
  const matchers = patterns.map(matcherFor);

  return (address) => matchers.some((matcher) => matcher.test(address));
};

const pageFile = (address: string): string =>
  `${address.slice(1)}${address.endsWith("/") ? "index" : ""}.html`;

// The same as Cloudflare does with "auto-trailing-slash".
export const fileAt = (names: Names, address: string): Place | undefined => {
  const name = address.slice(1);

  if (!name.endsWith(".html") && names.has(name)) {
    return { status: 200, name };
  }

  const plain = address.replace(/(?:\/index)?(?:\.html)?$/u, "").replace(/\/$/u, "");
  const ways = address.endsWith("/") ? [`${plain}/`, plain] : [plain, `${plain}/`];
  const location = ways.find((way) => names.has(pageFile(way)));

  if (location === undefined) {
    return undefined;
  }

  return location === address
    ? { status: 200, name: pageFile(location) }
    : { status: 307, location };
};

export const missingAt = (names: Names, address: string): Place => {
  const folders = address.split("/").slice(1, -1);

  const places = folders.map(
    (_, index) => `${folders.slice(0, folders.length - index).join("/")}/`,
  );

  const folder = [...places, ""].find((place) => names.has(`${place}404.html`)) ?? "";

  return { status: 404, name: `${folder}404.html` };
};
