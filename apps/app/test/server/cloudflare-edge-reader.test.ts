import { describe, expect, it } from "vite-plus/test";

import { type EdgeRequest, type EdgeRule, fateOf } from "../../hosting/cloudflare/edge.ts";

const HOST = "app.example.com";

const PASSES: EdgeRule = { kind: "block", ref: "none", does: "", when: 'http.host eq "x"' };

const read = (when: string, request: Partial<EdgeRequest> = {}) =>
  fateOf([{ kind: "block", ref: "r", does: "", when }], { host: HOST, path: "/", ...request });

describe("the reader", () => {
  // The table of Cloudflare:
  // https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.request.uri.path.extension/
  it.each([
    ["/foo", ""],
    ["/foo.mp3", "mp3"],
    ["/.mp3", ""],
    ["/.foo.mp3", "mp3"],
    ["/foo.tar.bz2", "bz2"],
    ["/foo.", ""],
    ["/foo.MP3", "mp3"],
  ])("finds the extension of %s as Cloudflare does", (path, extension) => {
    expect(read(`http.request.uri.path.extension eq "${extension}"`, { path }).kind).toBe(
      "blocked",
    );
  });

  it.each([
    ["not", 'not http.host eq "x" and http.host eq "x"', "passes"],
    ["and before or", 'http.host ne "x" or http.host eq "x" and http.host eq "x"', "blocked"],
    ["brackets", '(http.host ne "x" or http.host eq "x") and http.host eq "x"', "passes"],
    ["a quote in a text", String.raw`http.host eq "a\"b" or http.host ne "a\\b"`, "blocked"],
  ])("binds as Cloudflare does: %s", (_name, when, kind) => {
    expect(read(when).kind).toBe(kind);
  });

  it.each([
    ['http.request.uri.path matches "^/a"', "matches"],
    ['http.request.method eq "POST"', "http.request.method"],
    ["ip.src in $my_list", "ip.src"],
    ["ip.src.asnum in $my_list", "$"],
    ['upper(http.host) eq "X"', "upper"],
    ['http.host eq "a" xor http.host eq "b"', "xor"],
    ['http.host == "a"', "="],
    ['http.host eq r"a"', "r"],
    ["", ""],
    ['http.host eq "a', '"'],
    ['(http.host eq "a"', ""],
  ])("never guesses: %s", (when, word) => {
    expect(read(when)).toEqual({ kind: "not-read", by: "r", word });
  });

  it("says so also behind a rule that lets the request pass", () => {
    const unknown = { kind: "skip-browser-check", ref: "odd", does: "", when: "ssl" } as const;

    expect(fateOf([PASSES, unknown], { host: HOST, path: "/" })).toEqual({
      kind: "not-read",
      by: "odd",
      word: "ssl",
    });
  });
});
