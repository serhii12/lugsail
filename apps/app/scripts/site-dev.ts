import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";

import { isRunnableDevEnvironment, type ViteDevServer } from "vite";

import type * as siteModule from "../src/site/site.ts";
import { isAppAddress } from "./app-addresses.ts";
import { APP_DIR, contentDir, isPublicFile, siteInput } from "./site-input.ts";

export const DEV_ASSETS: siteModule.SiteAssets = {
  styles: ["/src/client/styles/global.css", "/virtual:stylex.css"],
  script: "/src/site/internal/view.ts",
};

const TYPES: ReadonlyMap<string | undefined, string> = new Map([
  ["html", "text/html"],
  ["md", "text/markdown"],
  ["txt", "text/plain"],
  ["xml", "application/xml"],
]);

// What only the server or Vite answers.
const NOT_A_PAGE = /^\/(?:api|auth|assets|src|node_modules|@|__|cdn-cgi)/u;

export const siteInDev = async (server: ViteDevServer): Promise<siteModule.Site> => {
  const { site } = server.environments;

  if (site === undefined || !isRunnableDevEnvironment(site)) {
    throw new Error("The dev server has no environment for the public pages.");
  }

  const { buildSite } = await site.runner.import<typeof siteModule>("/src/site/site.ts");

  return buildSite(siteInput(server.config.mode, DEV_ASSETS));
};

interface Page {
  readonly status: 200 | 404;
  readonly name: string;
  readonly text: string;
}

interface Redirect {
  readonly status: 307;
  readonly location: string;
}

type Answer = Page | Redirect;

const pageFile = (address: string): string =>
  `${address.slice(1)}${address.endsWith("/") ? "index" : ""}.html`;

// As "auto-trailing-slash" in cloudflare.config.ts does: a page has one address, and the other ways
// to write it lead there.
export const fileAt = (files: siteModule.Site["files"], address: string): Answer | undefined => {
  const name = address.slice(1);

  if (!name.endsWith(".html") && files.has(name)) {
    return { status: 200, name, text: files.get(name) ?? "" };
  }

  const plain = address.replace(/(?:\/index)?(?:\.html)?$/u, "").replace(/\/$/u, "");
  const ways = address.endsWith("/") ? [`${plain}/`, plain] : [plain, `${plain}/`];
  const location = ways.find((way) => files.has(pageFile(way)));

  if (location === undefined) {
    return undefined;
  }

  const file = pageFile(location);

  return location === address
    ? { status: 200, name: file, text: files.get(file) ?? "" }
    : { status: 307, location };
};

const missingAt = ({ files }: siteModule.Site, address: string): Answer => {
  const [, first = ""] = address.split("/");
  const name = [`${first}/404.html`, "404.html"].find((file) => files.has(file)) ?? "404.html";

  return { status: 404, name, text: files.get(name) ?? "" };
};

const answerTo = async (
  server: ViteDevServer,
  { method, headers }: IncomingMessage,
  address: string,
  shell: string,
): Promise<Answer | undefined> => {
  if (isAppAddress(address)) {
    return { status: 200, name: shell, text: readFileSync(join(APP_DIR, shell), "utf8") };
  }

  if (!/^(?:GET|HEAD)$/u.test(method ?? "") || NOT_A_PAGE.test(address) || isPublicFile(address)) {
    return undefined;
  }

  const site = await siteInDev(server);
  const isVisit = headers["sec-fetch-mode"] === "navigate";

  return fileAt(site.files, address) ?? (isVisit ? missingAt(site, address) : undefined);
};

// Shows the public pages, the app and the 404 as the build does, made new for each request.
export const serveSiteInDev = (server: ViteDevServer, shell: string): void => {
  const answer = async (
    request: IncomingMessage,
    response: ServerResponse,
    next: (error?: Error) => void,
  ) => {
    try {
      const url = request.url ?? "/";
      const { pathname, search } = new URL(url, "http://localhost");
      const found = await answerTo(server, request, pathname, shell);

      if (found === undefined) {
        next();

        return;
      }

      if (found.status === 307) {
        response.writeHead(307, { Location: `${found.location}${search}` });
        response.end();

        return;
      }

      const { status, name, text } = found;
      const type = TYPES.get(name.split(".").at(-1)) ?? "text/plain";

      response.writeHead(status, { "Content-Type": `${type}; charset=utf-8` });
      response.end(type === "text/html" ? await server.transformIndexHtml(url, text) : text);
    } catch (error) {
      next(error instanceof Error ? error : new Error(String(error)));
    }
  };

  server.watcher.add(contentDir(server.config.mode));
  server.watcher.on("all", (event, path) => {
    const isText = /^(?:content|messages)$/u.test(relative(APP_DIR, path).split(sep)[0] ?? "");

    if (isText && event === "change") {
      server.environments.client.hot.send({ type: "full-reload" });
    } else if (isText && /^(?:add|unlink)$/u.test(event)) {
      // The Worker holds the list of addresses, and only a restart gives it a new one.
      void server.restart();
    }
  });
  server.middlewares.use((request, response, next) => {
    void answer(request, response, next);
  });
};
