// The UI, end to end in process.
import { act } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import en from "../../messages/en.json" with { type: "json" };
import { readProblem } from "../../src/client/problem.ts";
import { eventually, type Outage, renderApp } from "./harness.tsx";

let cleanup: (() => void) | undefined;

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

const open = async (path: string, user: string | null, outage?: Outage) => {
  const view = await renderApp(path, user, outage);

  cleanup = view.unmount;

  return view;
};

describe("signed out", () => {
  it("sends the user to sign-in and remembers where they were going", async () => {
    const { router, container } = await open("/home", null);

    await eventually(() =>
      expect(container.querySelector("a")?.getAttribute("href")).toBe(
        "/auth/login?returnTo=%2Fhome",
      ),
    );
    expect(router.state.location.pathname).toBe("/signin");
    expect(router.state.location.search).toEqual({ returnTo: "/home" });
  });

  it.each(["/home%00evil", "//evil.example"])("drops the unsafe return path %s", async (path) => {
    const { container } = await open(`/signin?returnTo=${path}`, null);

    await eventually(() =>
      expect(container.querySelector("a")?.getAttribute("href")).toBe(
        "/auth/login?returnTo=%2Fhome",
      ),
    );
  });

  it("shows why the last sign-in failed", async () => {
    const { container } = await open("/signin?error=expired", null);

    await eventually(() => expect(container.textContent).toContain("took too long"));
  });
});

describe("signed in", () => {
  it("goes from / to the home page, which shows the user ID", async () => {
    const { container, router } = await open("/", "ana");

    await eventually(() => expect(container.querySelector("h1")?.textContent).toBe("Home"));
    expect(router.state.location.pathname).toBe("/home");
    expect(container.querySelector("main")?.textContent).toContain("Signed in as ana");
  });

  it("signs out with a real form POST, so the browser sends the CSRF headers", async () => {
    const { container } = await open("/home", "ana");

    await eventually(() => expect(container.querySelector("form")).not.toBeNull());

    const form = container.querySelector("form");

    expect(form?.getAttribute("action")).toBe("/auth/logout");
    expect(form?.getAttribute("method")).toBe("post");
    expect(form?.querySelector("button")?.type).toBe("submit");
  });

  it("shows a not-found page for an unknown path", async () => {
    const { container } = await open("/nothing-here", "ana");

    await eventually(() => expect(container.textContent).toContain("Page not found"));
  });
});

const openWithout = async (path: string) => {
  const view = await renderApp(path, null, undefined, false);

  cleanup = view.unmount;

  return view;
};

describe("sign-in turned off", () => {
  it.each(["/signin", "/home"])("has no page at %s", async (path) => {
    const { container } = await openWithout(path);

    await eventually(() => expect(container.textContent).toContain("Page not found"));
    expect(container.querySelector('a[href^="/auth"]')).toBeNull();
  });

  it("opens / with no question about who is there", async () => {
    const { container, router } = await openWithout("/");

    await eventually(() => expect(container.querySelector("h1")).not.toBeNull());
    expect(router.state.location.pathname).toBe("/");
  });
});

describe("errors", () => {
  it("shows an error screen and loads the page again on Try again", async () => {
    const outage: Outage = { down: true };
    const { container } = await open("/home", "ana", outage);

    await eventually(() => expect(container.textContent).toContain("Something went wrong"));

    outage.down = false;

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    );

    await act(async () => {
      retry?.click();
    });

    await eventually(() => expect(container.textContent).toContain("Signed in as ana"));
  });

  const answer = { type: "a", status: 503, code: "not-found", errors: null, traceId: "t-1" };

  it("shows the text of a code, and the reference that support asks for", async () => {
    const { container } = await open("/home", "ana", { down: true, says: JSON.stringify(answer) });

    await eventually(() =>
      expect(container.querySelector("[role=alert]")?.textContent).toBe(en.problem["not-found"]),
    );
    expect(container.textContent).toContain("t-1");
  });

  it("reads no problem from a code with its own toString, and does not throw", () => {
    expect(readProblem({ ...answer, code: { toString: 1 } })).toBeNull();
  });

  it.each([
    ["a code that every object has", { code: "constructor" }, true],
    ["the body of a proxy", { type: undefined, status: undefined, error: "no upstream" }, false],
    ["a blank reference", { traceId: "  " }, false],
    ["a field that is no text", { errors: [{ field: 123, code: "invalid" }] }, false],
  ])("shows the general text for %s", async (_case, change, hasReference) => {
    const says = JSON.stringify({ ...answer, ...change });
    const { container } = await open("/home", "ana", { down: true, says });

    await eventually(() =>
      expect(container.querySelector("[role=alert]")?.textContent).toBe(en.problem.unknown),
    );
    expect(container.textContent.includes("Reference")).toBe(hasReference);
  });
});
