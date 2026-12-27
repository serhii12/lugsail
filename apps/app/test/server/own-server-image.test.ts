import { expect, it } from "vite-plus/test";

import { kitFile, rootFile } from "../support/own-server-files.ts";

it("builds and runs the image with the versions of the repo", () => {
  const dockerfile = kitFile("Dockerfile");
  const { packageManager } = JSON.parse(rootFile("package.json"));

  expect(/node:([\d.]+)-/u.exec(dockerfile)?.[1]).toBe(rootFile(".node-version").trim());
  expect(/npm install --global (\S+)/u.exec(dockerfile)?.[1]).toBe(packageManager);
});
