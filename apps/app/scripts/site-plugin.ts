import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { createRunnableDevEnvironment, type ViteDevServer } from "vite";
import type { Plugin, UserConfig } from "vite-plus";

import { cloudflare } from "../hosting/cloudflare.ts";
import { FILE_HEADERS } from "../hosting/headers.ts";
import type * as siteModule from "../src/site/site.ts";
import { APP_PATTERNS } from "./app-addresses.ts";
import { DEV_ASSETS, serveSiteInDev, siteInDev } from "./site-dev.ts";
import { isPublicFile, siteInput } from "./site-input.ts";

const OUT_DIR = ".cloudflare/site";
const SHELL = "app-shell.html";
const MODULE = "virtual:site";
const RESOLVED = `\0${MODULE}`;

type Files = ReadonlyMap<string, string | Uint8Array>;

const CONFIG: UserConfig = {
  // One instance of this plugin for all environments, or the Worker would not see the pages.
  builder: { sharedConfigBuild: true },
  environments: {
    client: { build: { rollupOptions: { input: SHELL } } },
    site: {
      consumer: "server",
      dev: { createEnvironment: (name, config) => createRunnableDevEnvironment(name, config) },
      build: {
        outDir: OUT_DIR,
        emptyOutDir: true,
        emitAssets: true,
        copyPublicDir: false,
        manifest: false,
        minify: true,
        rollupOptions: {
          input: { site: "src/site/internal/entry.ts", view: "src/site/internal/view.ts" },
          output: {
            entryFileNames: ({ name }) => (name === "view" ? "site/view-[hash].js" : "[name].js"),
            assetFileNames: "site/[name]-[hash][extname]",
          },
        },
      },
    },
  },
};

const addressesOf = (files: Files, ending: string): ReadonlyArray<string> =>
  [...files.keys()].flatMap((name) => (name.endsWith(ending) ? [`/${name}`] : []));

const hostFiles = () =>
  cloudflare.filesFor({ shell: SHELL, appAddresses: APP_PATTERNS, headers: FILE_HEADERS });

const moduleFor = (assets: siteModule.SiteAssets, addresses: ReadonlyArray<string>): string =>
  `export const assets = ${JSON.stringify(assets)};\nexport const addresses = ${JSON.stringify(addresses)};`;

// Makes the public pages a part of the build, and shows the same pages in the dev server.
export const sitePlugin = (mode: string): Plugin => {
  const loaded = new Map<string, string | Uint8Array>();
  let dev: ViteDevServer | undefined;
  let built: { site: siteModule.Site; assets: siteModule.SiteAssets } | undefined;

  const listed = async (): Promise<string> => {
    if (mode === "test") {
      return moduleFor(DEV_ASSETS, ["/"]);
    }

    if (dev !== undefined) {
      return moduleFor(DEV_ASSETS, (await siteInDev(dev)).addresses);
    }

    if (built === undefined) {
      throw new Error("The public pages are built before the Worker, but they are not there.");
    }

    return moduleFor(built.assets, built.site.addresses);
  };

  return {
    name: "site",
    config: () => CONFIG,
    resolveId: (id) => (id === MODULE ? RESOLVED : undefined),
    load: (id) => (id === RESOLVED ? listed() : undefined),
    writeBundle(_options, bundle) {
      if (this.environment.name !== "site") {
        return;
      }

      for (const output of Object.values(bundle)) {
        if (output.fileName.startsWith("site/")) {
          loaded.set(output.fileName, output.type === "chunk" ? output.code : output.source);
        }
      }
    },
    async buildApp(builder) {
      await builder.build(builder.environments["site"]!);

      const assets = {
        styles: addressesOf(loaded, ".css"),
        script: addressesOf(loaded, ".js")[0] ?? "",
      };

      const entry = pathToFileURL(join(builder.config.root, OUT_DIR, "site.js")).href;
      const { buildSite }: typeof siteModule = await import(entry);

      built = { assets, site: await buildSite(siteInput(mode, assets)) };
    },
    generateBundle() {
      if (this.environment.name !== "client" || built === undefined) {
        return;
      }

      for (const [fileName, source] of [...loaded, ...built.site.files, ...hostFiles()]) {
        if (isPublicFile(`/${fileName}`)) {
          throw new Error(`Delete public/${fileName}. The build makes this file.`);
        }

        this.emitFile({ type: "asset", fileName, source });
      }
    },
    configureServer(server) {
      if (mode !== "test") {
        dev = server;
        serveSiteInDev(server, SHELL);
      }
    },
  };
};
