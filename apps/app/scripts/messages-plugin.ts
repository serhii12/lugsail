import { relative } from "node:path";

import { Predicate } from "effect";
import type { PluginOption } from "vite-plus";

import type { MessageTree } from "./message-rules.ts";
import { APP_DIR, catalogModule, CATALOGS, readFolder, updateCatalogs } from "./messages.ts";

const TEST_FOLDER = "test/messages";

const pathInApp = (id: string): string => relative(APP_DIR, id).replaceAll("\\", "/");

// Keeps the generated file right in a build and while the dev server runs.
export const messagesPlugin = (): PluginOption => ({
  name: "messages",
  buildStart() {
    updateCatalogs();
  },
  watchChange(id) {
    if (!/^messages\/[^/]+\.json$/u.test(pathInApp(id))) {
      return;
    }

    try {
      updateCatalogs();
    } catch (error) {
      this.warn(String(error));
    }
  },
});

const merge = (base: MessageTree, over: MessageTree): MessageTree =>
  Object.fromEntries(
    Object.entries({ ...base, ...over }).map(([key, value]) => {
      const below = base[key];

      return [
        key,
        Predicate.isString(value) || Predicate.isString(below) ? value : merge(below ?? {}, value),
      ];
    }),
  );

const read = (folder: string) =>
  new Map(readFolder(APP_DIR, folder).map(({ language, messages }) => [language, messages]));

const testCatalogs = (): string => {
  const inTests = [...read(TEST_FOLDER).keys()].map((language) => [language, TEST_FOLDER] as const);
  const real = read("messages");
  const all = new Map([...[...real.keys()].map((key) => [key, "messages"] as const), ...inTests]);

  return catalogModule(real.get("en") ?? {}, all);
};

const testMessages = (language: string): string => {
  const real = read("messages");
  const app = merge(real.get("en") ?? {}, real.get(language) ?? {});

  return JSON.stringify(merge(app, read(TEST_FOLDER).get(language) ?? {}));
};

// A test language says only what a test reads. English fills the rest, so a new text in the app
// needs no translation here.
export const testLanguagesPlugin = (): PluginOption => ({
  name: "test-languages",
  enforce: "pre",
  load(id) {
    const path = pathInApp(id);
    const language = /^test\/messages\/([^/]+)\.json$/u.exec(path)?.[1];

    if (language !== undefined) {
      return testMessages(language);
    }

    return path === CATALOGS ? testCatalogs() : null;
  },
});
