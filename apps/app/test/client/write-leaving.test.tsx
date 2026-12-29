import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "./harness.tsx";
import { held, openWritePage } from "./write-page.tsx";

let page: Awaited<ReturnType<typeof openWritePage>>;

const isStale = () => page.queryClient.getQueryState(["tenants"])?.isInvalidated;

afterEach(() => {
  page.unmount();
});

describe("a page that the person left", () => {
  beforeEach(async () => {
    page = await openWritePage();
  });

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
  page = await openWritePage({ isStrict: true });
  await page.click("Make");
  await page.ends("saved");

  expect(page.saved).toHaveBeenCalledOnce();
});

describe.each([
  ["Activity", "in Strict Mode", true],
  ["Activity", "without Strict Mode", false],
  ["Suspense", "in Strict Mode", true],
  ["Suspense", "without Strict Mode", false],
])("a form that %s hides, %s", (by, _mode, isStrict) => {
  const hide = () => page.click(`Hide by ${by}`);

  const saveWhileHidden = async () => {
    const { way, letGo } = held();

    page.ways.push(way);

    const { ended } = await page.start();

    await hide();
    await letGo();
    await act(() => ended);
    expect(page.saved).not.toHaveBeenCalled();
  };

  beforeEach(async () => {
    page = await openWritePage({ isStrict });
  });

  it("goes on once when it shows again, however often it hides after that", async () => {
    await saveWhileHidden();
    await page.click("Show");
    expect(page.saved.mock.calls).toEqual([[expect.objectContaining({ name: "Acme" })]]);
    expect(page.said()[0]).toBe("saved");

    await hide();
    await page.click("Show");
    expect(page.saved).toHaveBeenCalledOnce();
  });

  it("goes on once for each write that ended while it was hidden", async () => {
    const { submit } = await page.keep();

    await saveWhileHidden();
    await act(() => submit({ name: "Bolt" }));
    await page.click("Show");

    expect(page.saved.mock.calls.map(([{ name }]) => name)).toEqual(["Acme", "Bolt"]);
  });

  it("goes on once when it shows again before the write ends", async () => {
    const { way, letGo } = held();

    page.ways.push(way);

    const { ended } = await page.start();

    await hide();
    await page.click("Show");
    await letGo();
    await act(() => ended);

    expect(page.saved).toHaveBeenCalledOnce();
  });

  it("never goes on when it is removed and not shown again", async () => {
    await saveWhileHidden();
    await page.click("Leave");
    expect(page.said()).toEqual(["elsewhere"]);
    // A new form, which owes nothing.
    await page.click("Show");
    expect(page.said()[0]).toBe("idle");

    expect(page.saved).not.toHaveBeenCalled();
  });

  it("never goes on when the user changes before it shows again", async () => {
    await saveWhileHidden();
    await page.changeUser();
    await page.click("Show");

    expect(page.said()[0]).toBe("idle");
    expect(page.saved).not.toHaveBeenCalled();
  });
});
