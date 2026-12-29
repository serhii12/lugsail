import { spawnSync } from "node:child_process";
import { cpSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { Schema } from "effect";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { SERVER_PATHS } from "../../hosting/host.ts";
import { copyApp } from "../support/app-copy.ts";

const APP = join(import.meta.dirname, "../..");
const OUTPUT = ".cloudflare/output/v1/workers/default";
const TIMEOUT = 60_000;

let copy: string;

beforeAll(() => {
  copy = copyApp();

  for (const part of [
    "messages",
    "app-shell.html",
    "tsconfig.json",
    "tsr.config.json",
    "vite.config.ts",
  ]) {
    cpSync(join(APP, part), join(copy, part), { recursive: true });
  }

  const { status, stdout, stderr } = spawnSync(
    join(APP, "node_modules/.bin/vp"),
    ["build", "--mode", "production"],
    { cwd: copy, encoding: "utf8" },
  );

  if (status !== 0) {
    throw new Error(stdout + stderr);
  }
}, TIMEOUT);

afterAll(() => {
  rmSync(copy, { recursive: true, force: true });
});

const decodeAssets = Schema.decodeUnknownSync(
  Schema.Struct({
    assets: Schema.Struct({
      htmlHandling: Schema.Literal("auto-trailing-slash"),
      notFoundHandling: Schema.Literal("404-page"),
      runWorkerFirst: Schema.mutable(Schema.Array(Schema.String)),
    }),
  }),
);

// The built files and routing, with a Worker that only says that it ran.
const serveFiles = () => {
  const folder = join(copy, OUTPUT);

  const { assets } = decodeAssets(
    JSON.parse(readFileSync(join(folder, "worker.config.json"), "utf8")),
  );

  const contents = 'export default { fetch: () => new Response("the Worker ran") };';

  return new Miniflare({
    workers: [
      {
        config: {
          name: "files",
          compatibilityDate: "2026-12-17",
          manifest: {
            mainModule: "index.js",
            modulesRoot: "/",
            modules: { "index.js": { type: "esm", contents } },
          },
          assets: { ...assets, directory: join(folder, "assets"), hasUserWorker: true },
        },
      },
    ],
  });
};

const askAt = async (origin: URL, path: string, init: RequestInit = {}) => {
  const response = await fetch(new URL(path, origin), init);
  const { status, headers } = response;

  return { status, headers: Object.fromEntries(headers), text: await response.text() };
};

const namesIn = (part: string) =>
  readdirSync(join(copy, OUTPUT, "assets", part)).map((name) => `/${part}/${name}`);

describe("the files of a production build on Cloudflare", () => {
  it(
    "come without the Worker, and only one that is there stays for a year",
    async () => {
      const [app, site] = [namesIn("assets"), namesIn("site")];
      const miniflare = serveFiles();

      try {
        const origin = await miniflare.ready;

        const ask = (path: string) => askAt(origin, path);

        const files = await Promise.all([...app, ...site].map(ask));

        const safe = {
          "x-content-type-options": "nosniff",
          "cross-origin-resource-policy": "same-origin",
          "strict-transport-security": "max-age=63072000; includeSubDomains",
          "content-security-policy": expect.stringContaining("default-src 'self'"),
        };

        expect(app.length).toBeGreaterThan(5);
        expect(site.length).toBeGreaterThan(1);

        for (const file of files) {
          expect(file).toMatchObject({
            status: 200,
            headers: {
              ...safe,
              "cache-control": "public, max-age=31536000, immutable",
              "content-type": expect.stringMatching(/^text\/(?:javascript|css)/u),
              etag: expect.any(String),
            },
          });
          expect(file.text).not.toBe("the Worker ran");
        }

        const none = [
          "/assets/index-missing1.js",
          "/assets/api/v1/me",
          "/site/site-missing1.css",
          "/site/none",
        ];

        for (const missing of await Promise.all(none.map(ask))) {
          expect(missing).toMatchObject({
            status: 404,
            headers: {
              ...safe,
              "cache-control": "public, max-age=0, must-revalidate",
              "content-type": expect.stringContaining("text/html"),
            },
          });
          expect(missing.text).not.toBe("the Worker ran");
        }

        const server = SERVER_PATHS.filter((path) => path !== "/assets/*");
        const answers = await Promise.all(server.map((path) => ask(path.replaceAll("*", "v1/me"))));

        expect(answers.map(({ text }) => text)).toEqual(server.map(() => "the Worker ran"));
      } finally {
        await miniflare.dispose();
      }
    },
    TIMEOUT,
  );

  it(
    "have the same cache rule for each way to ask for a file of a public page",
    async () => {
      const miniflare = serveFiles();

      try {
        const origin = await miniflare.ready;

        const waysOf = async (path: string) => {
          const { headers } = await askAt(origin, path);
          const conditional = { headers: { "if-none-match": headers["etag"] ?? "" } };

          const answers = await Promise.all([
            askAt(origin, path, { method: "HEAD" }),
            askAt(origin, path, conditional),
            askAt(origin, path.replace("/site/", "/%73ite/")),
          ]);

          return answers.map(({ status, headers: sent }) => [status, sent["cache-control"]]);
        };

        const [name = ""] = namesIn("site");

        expect(await waysOf(name)).toEqual([
          [200, "public, max-age=31536000, immutable"],
          [304, "public, max-age=31536000, immutable"],
          [200, "public, max-age=31536000, immutable"],
        ]);
        // The 304 is about the page of a missing file, which the browser has. It asks each time.
        expect(await waysOf("/site/site-missing1.css")).toEqual([
          [404, "public, max-age=0, must-revalidate"],
          [304, "public, max-age=0, must-revalidate"],
          [404, "public, max-age=0, must-revalidate"],
        ]);
      } finally {
        await miniflare.dispose();
      }
    },
    TIMEOUT,
  );
});
