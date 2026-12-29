import { beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let product: Product;

beforeAll(() => {
  product = createProduct({});

  return () => product.remove();
});

beforeEach(() => product.reset());

const COMMAND = "sign-out-everyone";

it.each([
  ["a typed yes", { args: [COMMAND], typed: "yes" }],
  ["--yes", { args: [COMMAND, "--yes"] }],
])("signs everyone out after %s", async (_name, options) => {
  const { status, output, stdout } = await product.run("operator", options);

  expect({ status, output }).toMatchObject({ status: 0 });
  expect(JSON.parse(stdout)).toEqual({
    sessions: 3,
    signIns: 1,
    accessTokens: "valid-until-they-expire",
  });
  expect(product.calls()).toEqual(["operate"]);
  expect(Object.values(SECRETS).filter((secret) => output.includes(secret))).toEqual([]);
});

const AGAIN = "run-job-again";

it.each([
  ["a typed yes", { args: [AGAIN], first: "whole-id\n", typed: "yes" }, 0, 2],
  ["--yes", { args: [AGAIN, "--yes"], first: "whole-id\n" }, 0, 2],
  ["another answer", { args: [AGAIN], first: "whole-id\n", typed: "no" }, 1, 1],
  ["nobody there", { args: [AGAIN], first: "whole-id\n" }, 2, 1],
  ["no ID", { args: [AGAIN, "--yes"] }, 2, 0],
  ["the ID in an argument", { args: [AGAIN, "whole-id", "--yes"], first: "whole-id\n" }, 2, 0],
])("runs a job again, or not, after %s", async (_name, options, code, programs) => {
  const { status, output, stdout } = await product.run("operator", options);

  expect({ status, output }).toMatchObject({ status: code });
  expect(stdout === "" ? null : JSON.parse(stdout)).toEqual(
    code === 0 ? { ref: "shortref", window: "new" } : null,
  );
  expect(product.calls()).toEqual(Array.from({ length: programs }, () => "operate"));
  expect(output).not.toContain("whole-id");
});

const SYNC = "sync-order";

it.each([
  ["a typed yes", { args: [SYNC], first: "whole-id\n", typed: "yes" }, 0, 2],
  ["--yes", { args: [SYNC, "--yes"], first: "whole-id\n" }, 0, 2],
  ["another answer", { args: [SYNC], first: "whole-id\n", typed: "no" }, 1, 1],
  ["nobody there", { args: [SYNC], first: "whole-id\n" }, 2, 1],
  ["no ID", { args: [SYNC, "--yes"] }, 2, 0],
  ["the ID in an argument", { args: [SYNC, "whole-id", "--yes"], first: "whole-id\n" }, 2, 0],
])("syncs an order, or not, after %s", async (_name, options, code, programs) => {
  const { status, output, stdout } = await product.run("operator", options);

  expect({ status, output }).toMatchObject({ status: code });
  expect(stdout === "" ? null : JSON.parse(stdout)).toEqual(
    code === 0 ? { ref: "shortref", was: "disputed" } : null,
  );
  expect(product.calls()).toEqual(Array.from({ length: programs }, () => "operate"));
  expect(output).not.toContain("whole-id");
});

it("says what is missing before it asks", async () => {
  const env = { STAND_IN_URL: "" };

  const { status, stdout, stderr } = await product.run("operator", {
    args: [COMMAND],
    env,
    typed: "yes",
  });

  expect({ status, stdout, stderr }).toEqual({
    status: 1,
    stdout: "",
    stderr: "STAND_IN_URL has no value.\n",
  });
});
