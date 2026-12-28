import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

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
vi.setConfig({ testTimeout: 30_000 });

let run: TokenRun;

beforeEach(async () => {
  run = await startTokenRun(DATABASES[0]?.database ?? "");
});

afterEach(async () => {
  await run.stop();
});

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
  expect(run.log()).toEqual([...CHECKED, "create"]);
});

it.each([
  ["no answer", () => run.fail("create", 503)],
  ["an answer that nobody can read", () => (run.answers.made = { id: 5, value: MADE.value })],
])("says that a token can be there after %s", async (_name, breakIt) => {
  breakIt();

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain(`A token with the name "${NAME}" can be there now`);
  expect(run.log()).toEqual([...CHECKED, "create"]);
});

// The stand-in for `gh` also says the token that it got.
const REFUSE = 'cat "$CALL-stdin" >&2; echo " HTTP 403" >&2; exit 1';

const HANDOFFS: ReadonlyArray<readonly [string, () => void, number]> = [
  ["the answer has no value", () => (run.answers.made = { id: MADE.id }), 5],
  ["Cloudflare refuses the new token", () => run.fail("verify", 403), 6],
  ["it is off", () => (run.answers.verified = { id: MADE.id, status: "disabled" }), 6],
  ["it is another one", () => (run.answers.verified = { id: "x", status: "active" }), 6],
  ["gh cannot set the secret", () => run.onGh("secret", REFUSE), 7],
  ["gh cannot set the variable", () => run.onGh("variable", REFUSE), 8],
];

it.each(HANDOFFS)("deletes only the new token when %s", async (_name, breakIt, steps) => {
  run.tokens.push({ id: "old-id", name: NAME });
  breakIt();

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("The new token is deleted again.");
  expect(run.log()).toEqual([...DONE.slice(0, steps), `delete ${MADE.id}`]);
});

it.each(HANDOFFS)("names the token when %s and it stays", async (_name, breakIt) => {
  breakIt();
  run.fail("delete", 500);

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain(`Its ID is ${MADE.id}, and its name is "${NAME}". Delete it`);
});

it("deletes the tokens of earlier runs, and only once GitHub has the new one", async () => {
  addOld();

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("which it then deletes: old-1, old-2");
  expect(stderr).toContain("A deploy that runs at that moment can fail, and you may run it again.");
  expect(run.log().slice(0, DONE.length)).toEqual(DONE);
  expect(run.log().slice(DONE.length).toSorted()).toEqual(["delete old-1", "delete old-2"]);
});

it("names an old token that it could not delete", async () => {
  addOld();
  run.fail("delete", 500);

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("GitHub has the new token, but");
  expect(stderr).toContain("old-1, old-2. Delete it");
});
