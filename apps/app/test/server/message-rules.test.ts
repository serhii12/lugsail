import { describe, expect, it } from "vite-plus/test";

import { messageProblems, type MessageTree } from "../../scripts/message-rules.ts";

const ENGLISH = {
  title: "Home",
  invites: {
    count: "{name}, you have {count, plural, one {# invitation} other {# invitations}}.",
  },
};

const SPANISH = {
  title: "Inicio",
  invites: {
    count:
      "{name}, tienes {count, plural, one {# invitación} many {# de invitaciones} other {# invitaciones}}.",
  },
};

const problemsIn = (language: string, messages: MessageTree, english: MessageTree = ENGLISH) =>
  messageProblems({ language: "en", messages: english }, [
    { language: "en", messages: english },
    { language, messages },
  ]);

const withCount = (count: string) => ({ ...SPANISH, invites: { count } });

const ARABIC_FORMS =
  "zero {لا دعوات} one {دعوة} two {دعوتان} few {# دعوات} many {# دعوةً} other {# دعوة}";

const arabic = (forms: string) => ({
  title: "الرئيسية",
  invites: { count: `{name}، {count, plural, ${forms}}` },
});

describe("message files", () => {
  it("accepts complete files", () => {
    expect(problemsIn("es", SPANISH)).toEqual([]);
    expect(problemsIn("ar", arabic(ARABIC_FORMS))).toEqual([]);
  });

  it("accepts an exact number and a tag beside the forms of the language", () => {
    const english = { a: "<b>{count, plural, =0 {None} one {#} other {#}}</b>" };

    expect(
      problemsIn("ja", { a: "<b>{count, plural, =0 {なし} other {#件}}</b>" }, english),
    ).toEqual([]);
  });

  it.each([
    [
      "a missing key",
      problemsIn("es", { title: "Inicio" }),
      'messages/es.json: "invites.count" is missing. Translate this and add it: "{name}, you have {count, plural, one {# invitation} other {# invitations}}."',
    ],
    [
      "a misspelled key",
      problemsIn("es", { ...SPANISH, titel: "Inicio" }),
      'messages/es.json: "titel" is not in messages/en.json. Fix the name or delete it.',
    ],
    [
      "a missing placeholder",
      problemsIn("es", withCount("{count, plural, one {#} many {#} other {#}}")),
      'messages/es.json: "invites.count" must use {name}, as the English text does.',
    ],
    [
      "a missing tag",
      problemsIn("es", { a: "hola" }, { a: "<b>hello</b>" }),
      'messages/es.json: "a" must use <b>, as the English text does.',
    ],
    [
      "a placeholder of another type",
      problemsIn("es", withCount("{name} {count}")),
      'messages/es.json: "invites.count" uses {count} as text, and the English text uses it as a number. Use the same kind.',
    ],
    [
      "a missing plural form",
      problemsIn("ar", arabic(ARABIC_FORMS.replace("two {دعوتان} ", ""))),
      'messages/ar.json: "invites.count" has no "two" form for {count}. This language needs: few, many, one, other, two, zero.',
    ],
    [
      "a missing form in English itself",
      problemsIn("ja", { a: "{n, plural, other {#}}" }, { a: "{n, plural, other {#}}" }),
      'messages/en.json: "a" has no "one" form for {n}. This language needs: one, other.',
    ],
    [
      "a missing form for an order, such as 2nd",
      problemsIn(
        "ja",
        { a: "{n, selectordinal, other {#}}" },
        { a: "{n, selectordinal, one {#st} few {#rd} other {#th}}" },
      ),
      'messages/en.json: "a" has no "two" form for {n}. This language needs: few, one, other, two.',
    ],
    [
      "a language that the runtime does not know",
      problemsIn("xx", SPANISH),
      'messages/xx.json: this version of Node does not know the language "xx". Name the file by a standard code, such as es or pt-BR.',
    ],
    [
      "a code that is not a language code",
      problemsIn("spanish_1", SPANISH),
      'messages/spanish_1.json: this version of Node does not know the language "spanish_1". Name the file by a standard code, such as es or pt-BR.',
    ],
    [
      "a code that is not written the standard way",
      problemsIn("ES-mx", SPANISH),
      "messages/ES-mx.json: rename this file to es-MX.json.",
    ],
    [
      "text that is not valid ICU",
      problemsIn("es", { ...SPANISH, title: "Inicio {" }),
      "messages/es.json: \"title\" is not a valid message (EXPECT_ARGUMENT_CLOSING_BRACE). Close each { and <tag>, and write '{' for a brace.",
    ],
    [
      "an empty text",
      problemsIn("es", { ...SPANISH, title: " " }),
      'messages/es.json: "title" is empty. Write the text.',
    ],
    [
      "a key that no code can read",
      problemsIn("es", { ...SPANISH, "a.b": "x" }),
      'messages/es.json: the key "a.b" may only have letters, digits, - and _.',
    ],
  ])("refuses %s", (_name, problems, expected) => {
    expect(problems).toContain(expected);
  });

  it("refuses a plural form that the language does not have", () => {
    expect(
      problemsIn("es", withCount("{name} {count, plural, one {#} mnay {#} many {#} other {#}}")),
    ).toEqual([
      'messages/es.json: "invites.count" has a form "mnay" for {count}. This language needs: many, one, other. An exact number is written =0.',
    ]);
  });

  it("refuses one name as a text and as a number", () => {
    const text = { a: "{n} {n, plural, one {#} other {#}}" };

    expect(problemsIn("ja", text, text)).toContain(
      'messages/en.json: "a" uses {n} as text and as a number. Give each its own name.',
    );
  });

  it.each(["{x, number}", "{x, date, short}", "{x, time}", "{x, select, a {A} other {B}}"])(
    "refuses %s, which no check here can compare",
    (text) => {
      expect(problemsIn("es", { a: text }, { a: text })).toContain(
        'messages/es.json: "a" formats {x} in the message, and the check cannot compare that yet. Use {x} and pass it in formatted, or use plural.',
      );
    },
  );

  it("refuses a plural with an offset", () => {
    const text = { a: "{n, plural, offset:1 one {#} other {#}}" };

    expect(problemsIn("en-GB", text, text).join("\n")).toContain("cannot compare that yet");
  });

  it("looks inside a plural form and a tag", () => {
    const english = { a: "<b>{n, plural, one {{who}} other {{who}}}</b>" };
    const spanish = { a: "<b>{n, plural, one {{whom}} many {#} other {#}}</b>" };

    expect(problemsIn("es", spanish, english)).toEqual([
      'messages/es.json: "a" must use {who}, as the English text does.',
      'messages/es.json: "a" uses {whom}, and the English text does not. Fix the name.',
    ]);
  });
});
