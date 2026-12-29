import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { projectPath } from "../../../../tools/oxlint/project-path.ts";
import config from "../../../../vite.config.ts";
import { CHECKOUTS } from "./rule-tester.ts";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));

describe("the path that a lint rule sees", () => {
  it("starts at the project, wherever the linter was started", () => {
    const filename = join(REPO, "apps/app/src/x.ts");

    const seen = [REPO, join(REPO, "apps/app"), dirname(REPO)].map((cwd) =>
      projectPath({ filename, cwd }),
    );

    expect(new Set(seen)).toEqual(new Set(["apps/app/src/x.ts"]));
  });

  it("has nothing of the folder above the project", () => {
    const seen = CHECKOUTS.map((place) => {
      const { cwd, filename } = place("src/x.ts");
      const separator = cwd.includes("\\") ? "\\" : "/";

      return projectPath({ cwd, filename: `${cwd}${separator}${filename}` });
    });

    expect(seen).toEqual(CHECKOUTS.map(() => "apps/app/src/x.ts"));
  });

  it.each([
    ["/tmp/test/lugsail/", "/tmp/test/lugsail/apps/app/src/x.ts"],
    ["C:\\test\\lugsail\\", String.raw`C:\test\lugsail\apps\app\src\x.ts`],
    ["/", "/apps/app/src/x.ts"],
  ])("starts at the project when its folder is written as %s", (cwd, filename) => {
    expect(projectPath({ cwd, filename })).toBe("apps/app/src/x.ts");
  });

  it("is what every override names, or only the end of a file name", () => {
    const patterns = (config.lint?.overrides ?? []).flatMap(({ files }) => files);

    expect(patterns.length).toBeGreaterThan(10);
    expect(patterns.filter((each) => !/^(?:apps\/\*\/|scripts\/|\*\*\/\*\.)/u.test(each))).toEqual(
      [],
    );
  });
});
