// Which file an address leads to, among the files of the build. For the dev server, and for a host that
// has no such rules of its own.

export type Place =
  | { readonly status: 200 | 404; readonly name: string }
  | { readonly status: 307; readonly location: string };

const decodedPart = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

// The address in a URL, decoded one time. Everything that looks at an address must look at this one, or
// a coded letter would pass one rule and not the next. A part that cannot be decoded stays as it is: no
// file has that name, and its folder still finds the 404 page in the language of the reader.
export const addressIn = (url: string): string =>
  new URL(url).pathname.split("/").map(decodedPart).join("/");

type Names = Pick<ReadonlySet<string>, "has">;

const HOLES = new Map([["*", ".*"]]);

// Only `:name`, for one part of an address, and `*`, for anything, are open. Every other sign of a
// pattern stands for itself.
const matcherFor = (pattern: string): RegExp => {
  const parts = pattern
    .split(/(:\w+|\*)/u)
    .map((part) => (part.startsWith(":") ? "[^/]+" : (HOLES.get(part) ?? RegExp.escape(part))));

  return new RegExp(`^${parts.join("")}$`, "u");
};

// Says whether an address fits one of the patterns.
export const matcherOf = (patterns: ReadonlyArray<string>): ((address: string) => boolean) => {
  const matchers = patterns.map(matcherFor);

  return (address) => matchers.some((matcher) => matcher.test(address));
};

const pageFile = (address: string): string =>
  `${address.slice(1)}${address.endsWith("/") ? "index" : ""}.html`;

// A page has one address, and the other ways to write it lead there. Cloudflare does the same with
// "auto-trailing-slash". Undefined when there is no such file.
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

// The nearest 404.html above the address.
export const missingAt = (names: Names, address: string): Place => {
  const folders = address.split("/").slice(1, -1);

  const places = folders.map(
    (_, index) => `${folders.slice(0, folders.length - index).join("/")}/`,
  );

  const folder = [...places, ""].find((place) => names.has(`${place}404.html`)) ?? "";

  return { status: 404, name: `${folder}404.html` };
};
