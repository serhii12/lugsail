import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { patternOf } from "../../scripts/app-addresses.ts";
import { imageSize } from "../../scripts/image-size.ts";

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
