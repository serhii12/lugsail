import { createServer as createSocketServer } from "node:net";

import { describe, expect, it } from "vite-plus/test";

import { VERIFY_AGENT } from "../../hosting/cloudflare/verify-agent.ts";
import {
  agents,
  checkOnce,
  listen,
  ORIGIN,
  readyAs,
  REQUEST_MS,
  savedText,
  scripted,
  serve,
  setUpVerify,
  type Site,
  STARTED,
  STYLES,
  verify,
} from "../support/cloudflare-verify.ts";

setUpVerify();

const HEALTH = "/api/health/ready";

describe("the first page and its styles", () => {
  it.each<[string, Site, string]>([
    ["a page with an error", { page: { status: 500 } }, "/ gave HTTP 500"],
    ["a page that sends the visitor away", { page: { status: 302 } }, "/ gave HTTP 302"],
    [
      "a page that is no HTML",
      { page: { type: "text/plain" } },
      '/ gave "text/plain", not text/html',
    ],
    ["an empty page", { page: { body: " \n" } }, "/ is empty"],
    [
      "a page with no stylesheet",
      { page: { body: '<link rel="icon" href="/site/site-a1b2.css"/>' } },
      "/ links no stylesheet of its own origin",
    ],
    [
      "a page with only a stylesheet of another site",
      { page: { body: '<link rel="stylesheet" href="https://app.invalid/a.css"/>' } },
      "/ links no stylesheet of its own origin",
    ],
    ["a stylesheet that is gone", { styles: { status: 404 } }, `${STYLES} gave HTTP 404`],
    [
      "a stylesheet that is no CSS",
      { styles: { type: "text/html" } },
      `${STYLES} gave "text/html", not text/css`,
    ],
    ["an empty stylesheet", { styles: { body: "" } }, `${STYLES} is empty`],
  ])("fail with %s", async (_name, site, why) => {
    expect(await scripted([readyAs("new")], site).check(1)).toMatchObject({
      verdict: "not ready",
      lastProblem: why,
    });
  });

  it.each([
    `<LINK HREF='${STYLES}' REL='preload Stylesheet'>`,
    `<link rel=stylesheet href=${STYLES}>`,
    `<link\n  href="site/site-a1b2.css"\n  rel="stylesheet">`,
  ])("find the stylesheet in %j", async (body) => {
    const { check, requests } = scripted([readyAs("new")], { page: { body } });

    expect(await check()).toMatchObject({ verdict: "ready", lastProblem: null });
    expect(requests.at(-1)?.address).toBe(`${ORIGIN}${STYLES}`);
  });
});

it("does not follow a page that sends the visitor away", async () => {
  const page = { status: 302, headers: { location: STYLES } };

  expect(await checkOnce(await serve({ version: "new" }, { page }), 2)).toMatchObject({
    verdict: "not ready",
    lastProblem: "/ gave HTTP 302",
    asked: [{ status: 200 }, { status: 302 }],
  });
});

const CHALLENGE = { status: 403, type: "text/html", headers: { "cf-mitigated": "challenge" } };

describe("a challenge by the edge", () => {
  it.each<[string, Site, ReadonlyArray<string>]>([
    ["/", { page: CHALLENGE }, ["/", "the stylesheet of /"]],
    [STYLES, { styles: CHALLENGE }, [STYLES]],
  ])("of %s fails nothing, and says what was not checked", async (path, site, notChecked) => {
    const result = await scripted([readyAs("new")], site).check();

    expect(result).toMatchObject({ verdict: "ready", lastProblem: null, notChecked });
    expect(result.asked.at(-1)).toMatchObject({
      path,
      status: 403,
      problem: "not checked, the edge challenged it",
    });
  });

  it.each<[string, Site, string, ReadonlyArray<string>]>([
    ["/", { page: CHALLENGE }, "/ and its stylesheet were", ["/", "the stylesheet of /"]],
    [STYLES, { styles: CHALLENGE }, `${STYLES} was`, [STYLES]],
  ])(
    "of %s gives one warning, and the file says what was not checked",
    async (_path, site, what, notChecked) => {
      const origin = await serve({ version: "new" }, site);
      const { code, stdout, stderr } = await verify(["new", "--origin", origin]);

      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(stdout).toContain(`Warning: ${what} not checked, because the edge challenged`);
      expect(stdout).toContain("the country or the network of this machine");
      expect(stdout.split("Warning").length).toBe(2);
      expect(JSON.parse(savedText())).toMatchObject({ verdict: "ready", notChecked });
    },
  );

  it("fails at the health address, which our rules let through", async () => {
    const { status, headers } = CHALLENGE;

    expect(await scripted([{ status, headers, body: "" }]).check(1)).toMatchObject({
      verdict: "not ready",
      lastProblem: "HTTP 403",
      notChecked: [],
    });
  });

  it.each<[string, Record<string, string>]>([
    ["a block", {}],
    ["another answer of the edge", { "cf-mitigated": "block" }],
  ])("is not the same as %s, which fails", async (_name, headers) => {
    const page = { ...CHALLENGE, headers };

    expect(await scripted([readyAs("new")], { page }).check(1)).toMatchObject({
      verdict: "not ready",
      lastProblem: "/ gave HTTP 403",
      notChecked: [],
    });
  });
});

it("says who asks, in each request", async () => {
  const { check, requests } = scripted([readyAs("new")]);

  await check();

  expect(requests.map(({ init }) => init)).toEqual(
    [HEALTH, "/", STYLES].map(() =>
      expect.objectContaining({
        headers: { "cache-control": "no-cache", "user-agent": VERIFY_AGENT },
        redirect: "manual",
      }),
    ),
  );
});

const goodAt = (milliseconds: number) => ({
  at: new Date(STARTED + milliseconds).toISOString(),
  milliseconds: REQUEST_MS,
  status: 200,
  problem: null,
});

it("reports each request with its status and time, and the verdict", async () => {
  const { check, pauses } = scripted([readyAs("old"), readyAs("new")]);
  const result = await check(20);

  const state = { path: HEALTH, contentType: "application/json" };

  expect(pauses).toEqual([2_000]);
  expect(result).toEqual({
    version: "new",
    origin: ORIGIN,
    verdict: "ready",
    lastProblem: null,
    notChecked: [],
    asked: [
      { ...goodAt(0), ...state, problem: 'wrong version, "old" is running' },
      { ...goodAt(2_500), ...state },
      { ...goodAt(3_000), path: "/", contentType: "text/html" },
      { ...goodAt(3_500), path: STYLES, contentType: "text/css" },
    ],
  });
});

describe("the saved file", () => {
  it("is there after a failure too, also when no answer came", async () => {
    const origin = `http://127.0.0.1:${await listen(createSocketServer())}`;

    expect((await verify(["new", "--origin", origin, "--limit", "1"])).code).toBe(1);

    const problem = "too slow, no answer in time";

    expect(JSON.parse(savedText())).toMatchObject({
      verdict: "not ready",
      lastProblem: problem,
      asked: [{ status: null, contentType: null, problem }],
    });
  });

  it.each(["/", "/a/path"])("has only the origin of an address that ends in %s", async (path) => {
    const origin = await serve({ version: "new" });

    expect(await verify(["new", "--origin", `${origin}${path}`])).toEqual({
      code: 0,
      stdout: `Version new is ready at ${origin}${path}.\n`,
      stderr: "",
    });
    expect(JSON.parse(savedText())).toMatchObject({ origin });
  });

  it("holds no secret of the environment, no cookie and no other header", async () => {
    const env = {
      CLOUDFLARE_API_TOKEN: "planted-token",
      AUTH_CLIENT_SECRET: "planted-auth-secret",
      RESEND_API_KEY: "planted-resend-key",
    };

    agents.clear();

    const origin = await serve({ version: "new" });

    expect((await verify(["new", "--origin", origin], env)).code).toBe(0);
    expect([...agents]).toEqual([VERIFY_AGENT]);
    expect(savedText()).not.toContain("planted");

    const good = {
      at: expect.any(String),
      milliseconds: expect.any(Number),
      status: 200,
      problem: null,
    };

    expect(JSON.parse(savedText())).toEqual({
      version: "new",
      origin,
      verdict: "ready",
      lastProblem: null,
      notChecked: [],
      asked: [
        { ...good, path: HEALTH, contentType: "application/json" },
        { ...good, path: "/", contentType: "text/html" },
        { ...good, path: STYLES, contentType: "text/css" },
      ],
    });
  });
});
