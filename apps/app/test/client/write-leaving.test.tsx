import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "./harness.tsx";
import { held, openWritePage } from "./write-page.tsx";

let page: Awaited<ReturnType<typeof openWritePage>>;

const isStale = () => page.queryClient.getQueryState(["tenants"])?.isInvalidated;

beforeEach(async () => {
  page = await openWritePage();
});

afterEach(() => {
  page.unmount();
});

describe("a page that the person left", () => {
  it("does not go on when they leave during the write, which still counts", async () => {
    const { way, letGo } = held();

    page.ways.push(way);

    const { ended } = await page.start();

    page.unmount();
    expect(isStale()).toBe(false);
    await letGo();
    await ended;

    expect(page.saved).not.toHaveBeenCalled();
    expect(isStale()).toBe(true);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("does not go on when they leave during the refresh", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const readsBefore = page.reading.count;

    page.reading.held = promise;

    const { ended } = await page.start();

    await eventually(() => expect(page.reading.count).toBeGreaterThan(readsBefore));
    page.unmount();
    await act(async () => resolve());
    await ended;

    expect(page.saved).not.toHaveBeenCalled();
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("does not go on when the write ends right after the page is gone", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const lastStep = vi.fn<() => Promise<void>>(() => promise);

    page.queryClient.getMutationCache().config.onSuccess = lastStep;

    const { ended } = await page.start();

    await eventually(() => expect(lastStep).toHaveBeenCalled());
    await page.leave(resolve);
    await ended;

    expect(page.saved).not.toHaveBeenCalled();
  });
});

it("hands over a saved write once under Strict Mode, which runs each effect twice", async () => {
  page.unmount();
  page = await openWritePage({ isStrict: true });
  await page.click("Make");
  await page.ends("saved");

  expect(page.saved).toHaveBeenCalledOnce();
});
