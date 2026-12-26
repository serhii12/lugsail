import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { useProblemText, useFieldErrorText } from "../../src/client/error-text.ts";
import { savedLanguages, saveLanguage, showLanguage } from "../../src/client/language.ts";
import { LanguageProvider } from "../../src/client/ui/language-provider.tsx";
import type { Messages } from "../../src/language/catalogs.gen.ts";
import { loadCatalog, pickLanguage } from "../../src/language/language.ts";
import type { ProblemBody, ProblemCode } from "../../src/server/app/problem.ts";
import type { FieldIssue } from "../../src/server/foundation/field-issues.ts";
import { eventually, renderApp } from "./harness.tsx";

let cleanup: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});

describe("the pages in another language", () => {
  it.each([
    ["es", "Iniciar sesión", "Se agotó el tiempo. Inténtalo de nuevo."],
    ["ar", "تسجيل الدخول", "انتهت المهلة. حاول مرة أخرى."],
    ["ja", "ログイン", "時間切れです。もう一度お試しください。"],
  ])("show the sign-in page in %s", async (language, title, expired) => {
    const { container, unmount } = await renderApp(
      "/signin?error=expired",
      null,
      undefined,
      true,
      language,
    );

    cleanup = unmount;
    await eventually(() => expect(container.querySelector("h1")?.textContent).toBe(title));
    expect(container.querySelector("[role=alert]")?.textContent).toBe(expired);
  });

  it("keep a name apart from right-to-left text", async () => {
    const { container, unmount } = await renderApp("/home", "ana", undefined, true, "ar");

    cleanup = unmount;
    await eventually(() =>
      expect(container.querySelector("main p")?.textContent).toBe("سجّلت الدخول باسم ana"),
    );
    expect(container.querySelector("main bdi")?.textContent).toBe("ana");
    expect(container.querySelector("header bdi")?.textContent).toBe("ana");
  });
});

describe("the language of the browser", () => {
  it("is the saved choice first, then the list of the browser", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["es-ES", "en"]);
    expect(pickLanguage(savedLanguages())).toBe("es");

    saveLanguage(pickLanguage(["ar"]));
    expect(pickLanguage(savedLanguages())).toBe("ar");
  });

  it("still works when the browser refuses storage", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ja"]);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    expect(pickLanguage(savedLanguages())).toBe("ja");
  });

  it("goes on the page with its direction", async () => {
    showLanguage(await loadCatalog(pickLanguage(["ar"])));
    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");

    showLanguage(await loadCatalog(pickLanguage(["en"])));
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
  });
});

// From JSON, as in the app, so it can also hold a code that the types do not know.
const problemWith = (code: string): ProblemBody =>
  JSON.parse(`{ "type": "", "status": 400, "code": "${code}", "errors": null, "traceId": "t" }`);

const Texts = ({
  problem,
  issue,
}: {
  readonly problem: ProblemBody | null;
  readonly issue: FieldIssue;
}) => {
  const problemText = useProblemText();
  const fieldErrorText = useFieldErrorText();

  return (
    <>
      <p>{problemText(problem)}</p>
      <p>{fieldErrorText(issue)}</p>
    </>
  );
};

const textsOf = async (language: string, problem: ProblemBody | null, issue: FieldIssue) => {
  const catalog = await loadCatalog(pickLanguage([language]));
  const container = document.createElement("div");
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <LanguageProvider catalog={catalog}>
        <Texts problem={problem} issue={issue} />
      </LanguageProvider>,
    );
  });

  const texts = [...container.querySelectorAll("p")].map(({ textContent }) => textContent);

  act(() => root.unmount());

  return texts;
};

const TOO_LONG: FieldIssue = { field: "name", code: "too-long", params: { max: 2 } };

describe("a code from the API", () => {
  it.each([
    ["en", "Too many requests. Wait a minute and try again.", "Use at most 2 characters."],
    [
      "es",
      "Demasiadas solicitudes. Espera un minuto e inténtalo de nuevo.",
      "Usa como máximo 2 caracteres.",
    ],
    ["ar", "طلبات كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.", "استخدم حرفين كحد أقصى."],
    [
      "ja",
      "リクエストが多すぎます。1分ほど待ってから、もう一度お試しください。",
      "2文字以内で入力してください。",
    ],
  ])("becomes text in %s", async (language, problem, field) => {
    expect(await textsOf(language, problemWith("rate-limited"), TOO_LONG)).toEqual([
      problem,
      field,
    ]);
  });

  it("writes the limits of a number the way the language does", async () => {
    expect(
      await textsOf("en", null, {
        field: "value",
        code: "out-of-range",
        params: { min: 0, max: 600_000 },
      }),
    ).toEqual(["That did not work. Please try again.", "Use a number from 0 to 600,000."]);
  });

  it("becomes a general text when a newer server sends one that this page does not know", async () => {
    const issue: FieldIssue = JSON.parse('{ "field": "name", "code": "too-shiny" }');

    expect(await textsOf("en", problemWith("brand-new"), issue)).toEqual([
      "That did not work. Please try again.",
      "This is not right.",
    ]);
  });

  it("has exactly one text, and no text is left from a code that is gone", () => {
    expectTypeOf<keyof Messages["problem"]>().toEqualTypeOf<ProblemCode | "unknown">();
    expectTypeOf<keyof Messages["field"]>().toEqualTypeOf<FieldIssue["code"] | "unknown">();
  });
});
