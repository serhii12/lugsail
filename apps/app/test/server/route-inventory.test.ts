import { expect, it } from "vite-plus/test";

import { onceWithoutContract } from "../contracts/once.ts";
import { actions, createBoards } from "../support/boards.ts";
import { codesWithoutText } from "../support/route-inventory.ts";

const boards = Object.values(actions);

// The routes against the actions are checked by the manifest, at start-up and in manifest.test.ts.
// This file checks the texts and the stores of the actions.
it("finds an action code whose text is missing, a group or waits for a value", () => {
  const texts = { fine: "Taken.", group: { a: "Taken." }, open: "{name} is taken." };

  expect(codesWithoutText([{ refuses: ["fine", "group", "open", "constructor"] }], texts)).toEqual([
    "group",
    "open",
    "constructor",
  ]);
});

it("finds a `once` action whose stores nothing tests", () => {
  const { ready } = createBoards();

  expect(onceWithoutContract(boards, [])).toEqual([
    "make_result is not in test/contracts/once-actions.ts",
  ]);
  expect(onceWithoutContract(boards, [{ ready: ready.makeResult }])).toEqual([]);
});
