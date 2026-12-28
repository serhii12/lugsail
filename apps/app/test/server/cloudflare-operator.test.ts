import { beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

// Each one starts a real program.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let product: Product;

beforeAll(() => {
  product = createProduct({});

  return () => product.remove();
});

beforeEach(() => product.reset());

const COMMAND = "sign-out-everyone";

it.each([
  ["a typed yes", { args: [COMMAND], typed: "yes" }, 0, ["operate"]],
  ["--yes", { args: [COMMAND, "--yes"] }, 0, ["operate"]],
  ["another answer", { args: [COMMAND], typed: "no" }, 1, []],
  ["nobody there", { args: [COMMAND] }, 2, []],
  ["a wrong argument", { args: [COMMAND, "--force", "--yes"] }, 2, []],
])("ends with the right code after %s", async (_name, options, code, calls) => {
  const { status, output, stdout } = await product.run("operator", options);

  expect({ status, output }).toMatchObject({ status: code });
  expect(stdout === "" ? null : JSON.parse(stdout)).toEqual(
    code === 0 ? { sessions: 3, signIns: 1, accessTokens: "valid-until-they-expire" } : null,
  );
  expect(product.calls()).toEqual(calls);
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
