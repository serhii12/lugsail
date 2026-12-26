import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { getMimeType } from "hono/utils/mime";

import { fileAt, matcherOf, missingAt, type Place } from "../addresses.ts";
import type { HostEnv, ServingRules } from "../host.ts";

const REVALIDATE = "public, max-age=0, must-revalidate";

// Not in Hono's list. A browser would download a file with no type.
const MORE_TYPES: ReadonlyMap<string, string> = new Map([["md", "text/markdown; charset=utf-8"]]);

const typeOf = (name: string): string =>
  MORE_TYPES.get(name.split(".").at(-1) ?? "") ?? getMimeType(name) ?? "application/octet-stream";

// The name of each file, with a mark of what is in it. What starts with a dot is for tools.
const listFiles = async (folder: string): Promise<ReadonlyMap<string, string>> => {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });

  const files = entries.flatMap((entry) => {
    const name = relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/");

    return entry.isFile() && !/(?:^|\/)\./u.test(name) ? [name] : [];
  });

  return new Map(
    await Promise.all(
      files.map(async (name) => {
        const hash = createHash("sha256").update(await readFile(join(folder, name)));

        return [name, `"${hash.digest("base64url")}"`] as const;
      }),
    ),
  );
};

const decoded = (address: string): string => {
  try {
    return decodeURIComponent(address);
  } catch {
    // Not an address of a file, and no file has this name.
    return "/%";
  }
};

const headersFor = (rules: ServingRules) => {
  const matchers = [...rules.headers].map(
    ([pattern, values]) => [matcherOf([pattern]), values] as const,
  );

  return (address: string): Headers => {
    const headers = new Headers({ "Cache-Control": REVALIDATE });

    for (const [matches, values] of matchers) {
      if (matches(address)) {
        Object.entries(values).forEach(([name, value]) => headers.set(name, value));
      }
    }

    return headers;
  };
};

// Reads the list of files once. Only a name on that list is ever opened, so no address leads out of
// the folder.
export const staticFiles = async (
  folder: string,
  rules: ServingRules,
): Promise<HostEnv["ASSETS"]> => {
  const files = await listFiles(folder);
  const isApp = matcherOf(rules.appAddresses);
  const headersAt = headersFor(rules);

  const placeOf = (address: string): Place =>
    isApp(address)
      ? { status: 200, name: rules.shell }
      : (fileAt(files, address) ?? missingAt(files, address));

  return {
    fetch: async ({ url, method, headers: asked }) => {
      const { pathname, search } = new URL(url);
      const headers = headersAt(pathname);

      if (method !== "GET" && method !== "HEAD") {
        headers.set("Allow", "GET, HEAD");

        return new Response(null, { status: 405, headers });
      }

      const place = placeOf(decoded(pathname));

      if (place.status === 307) {
        headers.set("Location", encodeURI(place.location) + search);

        return new Response(null, { status: 307, headers });
      }

      const etag = files.get(place.name) ?? "";

      headers.set("Content-Type", typeOf(place.name));
      headers.set("ETag", etag);

      if (place.status === 200 && asked.get("if-none-match")?.includes(etag) === true) {
        return new Response(null, { status: 304, headers });
      }

      const body = method === "HEAD" ? null : await readFile(join(folder, place.name));

      return new Response(body, { status: place.status, headers });
    },
  };
};
