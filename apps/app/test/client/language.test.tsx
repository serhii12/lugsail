import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { useFieldErrorText } from "../../src/client/error-text.ts";
import { useChooseLanguage } from "../../src/client/language.ts";
import { LanguageProvider } from "../../src/client/ui/language-provider.tsx";
import { loadCatalog } from "../../src/language/language.ts";
import { eventually } from "./harness.tsx";

afterEach(() => {
  vi.restoreAllMocks();
});

const Probe = () => {
  const choose = useChooseLanguage();
  const fieldErrorText = useFieldErrorText();

  return (
    <button onClick={() => void choose("de")}>
      {fieldErrorText({ field: "a", code: "too-large", params: { max: 600_000 } })}
    </button>
  );
};

it("switches texts and numbers at once, also when the browser blocks storage", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("denied", "SecurityError");
  });

  const container = document.createElement("div");
  const root = createRoot(container);
  const first = await loadCatalog("en");

  await act(async () => {
    root.render(
      <LanguageProvider first={first}>
        <Probe />
      </LanguageProvider>,
    );
  });
  expect(container.textContent).toContain("600,000");

  await act(async () => container.querySelector("button")?.click());
  await eventually(() => expect(container.textContent).toContain("600.000"));
  expect(document.documentElement.lang).toBe("de");

  act(() => root.unmount());
});
