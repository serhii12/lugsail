import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { matcherOf, patternOf } from "../../scripts/app-addresses.ts";
import { imageSize } from "../../scripts/image-size.ts";
import { fileAt } from "../../scripts/site-dev.ts";

const folder = mkdtempSync(join(tmpdir(), "images-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the size of an image", () => {
  // The first bytes of real pictures of 37 by 21.
  it.each([
    ["PNG", "iVBORw0KGgoAAAANSUhEUgAAACUAAAAV"],
    [
      "JPEG",
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAVACUDARE=",
    ],
    ["WebP", "UklGRkoAAABXRUJQVlA4ID4AAABQAwCdASolABUA"],
    ["WebP with no loss", "UklGRhwAAABXRUJQVlA4TBAAAAAvJAAFAAcQ"],
    ["WebP with transparency", "UklGRnIAAABXRUJQVlA4WAoAAAAQAAAAJAAAFAAA"],
  ])("is read from a %s", (name, start) => {
    const file = join(folder, name);

    writeFileSync(file, Buffer.from(start, "base64"));

    expect(imageSize(file)).toEqual({ width: 37, height: 21 });
  });
});

it.each([
  ["/_app/boards/$id", "/boards/:id"],
  ["/docs/$", "/docs/*"],
  ["/(shop)/cart_/pay", "/cart/pay"],
])("finds the address of the route %s", (route, address) => {
  expect(patternOf(route)).toBe(address);
});

it.each([
  ["/boards/:id", "/boards/7", true],
  ["/boards/:id", "/boards/7/pins", false],
  ["/docs/*", "/docs/a/b", true],
  ["/v1.2/:id", "/v1.2/7", true],
  ["/v1.2/:id", "/v1x2/7", false],
  ["/a/*/b/*", "/a/1/b/2", true],
  ["/a/*/b/*", "/a/1/b", false],
  ["/a+b", "/aab", false],
])("the pattern %s and the address %s: %s", (pattern, address, matches) => {
  expect(matcherOf(pattern).test(address)).toBe(matches);
});

// The table of "auto-trailing-slash" in Cloudflare's docs. e2e/site.spec.ts asks the built Worker.
it.each([
  ["/", 200, "index.html"],
  ["/index.html", 307, "/"],
  ["/es", 307, "/es/"],
  ["/es/", 200, "es/index.html"],
  ["/es/index", 307, "/es/"],
  ["/es/index.html", 307, "/es/"],
  ["/blog/ink", 200, "blog/ink.html"],
  ["/blog/ink/", 307, "/blog/ink"],
  ["/blog/ink.html", 307, "/blog/ink"],
  ["/blog/ink.md", 200, "blog/ink.md"],
])("the dev server answers %s as the build does", (address, status, place) => {
  const names = ["index.html", "es/index.html", "blog/ink.html", "blog/ink.md"];
  const found = fileAt(new Map(names.map((name) => [name, name])), address);

  expect(found).toMatchObject({ status, [status === 200 ? "name" : "location"]: place });
});
