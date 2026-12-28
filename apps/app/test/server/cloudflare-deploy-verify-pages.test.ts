import { describe, expect, it } from "vite-plus/test";

import { VERIFY_AGENT } from "../../hosting/cloudflare/verify-agent.ts";
import {
  agents,
  failure,
  savedText,
  serve,
  setUpVerify,
  type Site,
  STYLES,
  verify,
} from "../support/cloudflare-verify.ts";

setUpVerify();

describe("the first page and its styles", () => {
  it.each<[string, Site, string]>([
    ["a page with an error", { page: { status: 500 } }, "/ gave HTTP 500"],
    ["a page that sends the visitor away", { page: { status: 302 } }, "/ gave HTTP 302"],
    ["a page that is no HTML", { page: { type: "text/plain" } }, '/ gave "text/plain"'],
    ["an empty page", { page: { body: " \n" } }, "/ is empty"],
    [
      "a page with no stylesheet",
      { page: { body: '<link rel="icon" href="/site/site-a1b2.css"/>' } },
      "/ links no stylesheet",
    ],
    [
      "a page with only a stylesheet of another site",
      { page: { body: '<link rel="stylesheet" href="https://app.invalid/a.css"/>' } },
      "/ links no stylesheet",
    ],
    ["a stylesheet that is gone", { styles: { status: 404 } }, `${STYLES} gave HTTP 404`],
    [
      "a stylesheet that is no CSS",
      { styles: { type: "text/html" } },
      `${STYLES} gave "text/html", not text/css`,
    ],
    ["an empty stylesheet", { styles: { body: "" } }, `${STYLES} is empty`],
  ])("fail with %s", async (_name, site, why) => {
    expect(await failure(await serve([{ version: "new" }], site))).toContain(`Last answer: ${why}`);
  });

  it.each([
    `<LINK HREF='${STYLES}' REL='preload Stylesheet'>`,
    `<link rel=stylesheet href=${STYLES}>`,
    `<link\n  href="site/site-a1b2.css"\n  rel="stylesheet">`,
  ])("find the stylesheet in %j", async (body) => {
    const origin = await serve([{ version: "new" }], { page: { body } });

    expect((await verify(["new", "--origin", origin])).code).toBe(0);
  });
});

// What Cloudflare sends in place of the page: a status of 403, HTML, and this header.
const CHALLENGE = { status: 403, type: "text/html", headers: { "cf-mitigated": "challenge" } };

describe("a challenge by the edge", () => {
  it.each<[string, Site, string, ReadonlyArray<string>]>([
    ["/", { page: CHALLENGE }, "/ and its stylesheet were", ["/", "the stylesheet of /"]],
    [STYLES, { styles: CHALLENGE }, `${STYLES} was`, [STYLES]],
  ])("of %s fails nothing, and says what was not checked", async (path, site, what, notChecked) => {
    const origin = await serve([{ version: "new" }], site);
    const { code, output } = await verify(["new", "--origin", origin]);

    expect(code).toBe(0);
    expect(output).toContain(`Warning: ${what} not checked, because the edge challenged`);
    expect(output).toContain("the country or the network of this machine");
    expect(output.split("Warning").length).toBe(2);

    const saved = JSON.parse(savedText());

    expect(saved).toMatchObject({ verdict: "ready", notChecked });
    expect(saved.asked.at(-1)).toMatchObject({
      path,
      status: 403,
      problem: "not checked, the edge challenged it",
    });
  });

  it("fails at the health address, which our rules let through", async () => {
    const { status, headers } = CHALLENGE;
    const origin = await serve([{ status, headers, body: "" }]);

    expect(await failure(origin)).toContain("Last answer: HTTP 403");
    expect(JSON.parse(savedText())).toMatchObject({ verdict: "not ready", notChecked: [] });
  });

  it("is not the same as a block, which fails", async () => {
    const page = { ...CHALLENGE, headers: {} };

    expect(await failure(await serve([{ version: "new" }], { page }))).toContain(
      "Last answer: / gave HTTP 403",
    );
  });
});

it("says who asks, in each request", async () => {
  agents.clear();
  await verify(["new", "--origin", await serve([{ version: "new" }])]);

  expect([...agents]).toEqual([VERIFY_AGENT]);
});

describe("the saved file", () => {
  it("has each request with its status and time, and the verdict", async () => {
    const origin = await serve([{ version: "old" }, { version: "new" }]);

    await verify(["new", "--origin", origin, "--limit", "20"]);

    const good = { at: expect.any(String), milliseconds: expect.any(Number), problem: null };
    const state = { ...good, path: "/api/health/ready", contentType: "application/json" };

    expect(JSON.parse(savedText())).toEqual({
      version: "new",
      origin,
      verdict: "ready",
      lastProblem: null,
      notChecked: [],
      asked: [
        { ...state, status: 200, problem: 'wrong version, "old" is running' },
        { ...state, status: 200 },
        { ...good, path: "/", status: 200, contentType: "text/html" },
        { ...good, path: STYLES, status: 200, contentType: "text/css" },
      ],
    });
  });

  it("is there after a failure too, also when no answer came", async () => {
    await failure("https://app.invalid");

    expect(JSON.parse(savedText())).toMatchObject({
      verdict: "not ready",
      lastProblem: "bad address (ENOTFOUND)",
      asked: [{ status: null, contentType: null, problem: "bad address (ENOTFOUND)" }],
    });
  });

  it("holds no secret of the environment, no cookie and no other header", async () => {
    const env = {
      CLOUDFLARE_API_TOKEN: "planted-token",
      AUTH_CLIENT_SECRET: "planted-auth-secret",
      RESEND_API_KEY: "planted-resend-key",
    };

    const origin = await serve([{ version: "new" }]);

    expect((await verify(["new", "--origin", origin], env)).code).toBe(0);
    expect(savedText()).toContain('"ready"');
    expect(savedText()).not.toContain("planted");
  });
});
