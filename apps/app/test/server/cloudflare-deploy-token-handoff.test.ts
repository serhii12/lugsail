import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CHECKED,
  DATABASES,
  DONE,
  MADE,
  NAME,
  startTokenRun,
  type TokenRun,
} from "../support/cloudflare-token.ts";

// Each one starts a real program. What can go wrong from the moment that the token is made.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let run: TokenRun;

beforeAll(async () => {
  run = await startTokenRun(DATABASES[0]?.database ?? "");

  return () => run.stop();
});

beforeEach(() => run.reset());

const addOld = () => {
  run.tokens.push(
    { id: "old-1", name: NAME },
    ...Array.from({ length: 110 }, (_, index) => ({ id: `other-${index}`, name: "other" })),
    { id: "near-1", name: `${NAME}-2` },
    { id: "near-2", name: NAME.toUpperCase() },
    { id: "old-2", name: NAME },
  );
};

it("deletes no token when Cloudflare refuses to make one", async () => {
  run.tokens.push({ id: "old-id", name: NAME });
  run.fail("create", 400);

  expect((await run.start()).status).toBe(1);
  expect(run.log()).toEqual([...CHECKED, "gh variable set", "create"]);
});

it.each([
  ["no answer", () => run.fail("create", 503)],
  ["an answer that nobody can read", () => (run.answers.made = { id: 5, value: MADE.value })],
])("says that a token can be there after %s", async (_name, breakIt) => {
  breakIt();

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain(`A token with the name "${NAME}" can be there now`);
  expect(run.log()).toEqual([...CHECKED, "gh variable set", "create"]);
});

// The stand-in for `gh` also says the token that it got.
const REFUSE = 'cat "$CALL-stdin" >&2; echo " HTTP 403" >&2; exit 1';

const HANDOFFS: ReadonlyArray<readonly [string, () => void, number]> = [
  ["the answer has no value", () => (run.answers.made = { id: MADE.id }), 6],
  ["the value is null", () => (run.answers.made = { id: MADE.id, value: null }), 6],
  ["Cloudflare refuses the new token", () => run.fail("verify", 403), 7],
  ["it is off", () => (run.answers.verified = { id: MADE.id, status: "disabled" }), 7],
  ["it is another one", () => (run.answers.verified = { id: "x", status: "active" }), 7],
  ["gh cannot set the secret", () => run.onGh("secret", REFUSE), 8],
];

it("makes no token when gh cannot set the variable", async () => {
  run.tokens.push({ id: "old-id", name: NAME });
  run.onGh("variable", REFUSE);

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("gh could not set the variable CLOUDFLARE_ACCOUNT_ID.");
  expect(stderr).toContain("No token was made.");
  expect(run.created).toEqual([]);
  expect(run.log()).toEqual([...CHECKED, "gh variable set"]);
});

it.each(["variable", "secret"])("hides the login of gh when gh %s says it", async (command) => {
  run.onGh(command, 'echo "bad $GH_TOKEN and $GITHUB_TOKEN" >&2; exit 1');

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain("bad <GH_TOKEN> and <GITHUB_TOKEN>");
});

it.each(HANDOFFS)("deletes only the new token when %s", async (_name, breakIt, steps) => {
  run.tokens.push({ id: "old-id", name: NAME });
  breakIt();

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("The new token is deleted again.");
  expect(run.log()).toEqual([...DONE.slice(0, steps), `delete ${MADE.id}`]);
});

it.each(HANDOFFS.filter(([name]) => !["the value is null", "it is another one"].includes(name)))(
  "names the token when %s and it stays",
  async (_name, breakIt) => {
    breakIt();
    run.fail("delete", 500);

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain(`Its ID is ${MADE.id}, and its name is "${NAME}". Delete it`);
  },
);

it("deletes the tokens of earlier runs, and only once GitHub has the new one", async () => {
  addOld();

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("which it then deletes: old-1, old-2");
  expect(stderr).toContain("A deploy that runs at that moment can fail, and you may run it again.");
  expect(run.log().slice(0, DONE.length)).toEqual(DONE);
  expect(run.log().slice(DONE.length).toSorted()).toEqual(["delete old-1", "delete old-2"]);
});

it("counts an old token as deleted when somebody else was faster", async () => {
  addOld();
  run.fail("delete", 404);

  const { status, stdout, stderr } = await run.start();

  expect({ status, stderr }).toMatchObject({ status: 0 });
  expect(JSON.parse(stdout)).toMatchObject({ id: MADE.id });
  expect(stderr).not.toContain("could not be deleted");
  expect(run.log().slice(DONE.length).toSorted()).toEqual(["delete old-1", "delete old-2"]);
});

it.each([403, 500])("names an old token that it could not delete after %i", async (code) => {
  addOld();
  run.fail("delete", code);

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("GitHub has the new token, but");
  expect(stderr).toContain("old-1, old-2. Delete it");
});

it.each([
  [
    "it is off",
    () => (run.answers.verifiedAgain = { id: MADE.id, status: "disabled" }),
    "dead one",
  ],
  ["Cloudflare refuses it", () => run.fail("verify again", 401), "dead one"],
  ["nobody can tell", () => run.fail("verify again", 503), "did not say whether it still works"],
])("deletes nothing when GitHub has the new token and %s", async (_name, breakIt, sentence) => {
  addOld();
  breakIt();

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain(sentence);
  expect(run.log()).toEqual(DONE);
});

// HTTP 200, and no word that the token is gone.
describe.each([
  ["success: false", '{"success":false,"errors":[],"messages":[],"result":null}'],
  ["HTML", "<html>Please wait</html>"],
])("a delete that is answered with %s", (_name, body) => {
  beforeEach(() => {
    run.answers.deleted = body;
  });

  it("names the old tokens", async () => {
    addOld();

    const { status, stdout, stderr } = await run.start();

    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
    expect(stderr).toContain("an old one could not be deleted: old-1, old-2.");
  });

  it("names the new token after a failed handoff", async () => {
    run.fail("verify", 403);

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain(`The new token could not be deleted. Its ID is ${MADE.id}`);
  });
});
