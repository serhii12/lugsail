# Languages

Every text that a person reads is in `apps/app/messages`, in five languages: English, Spanish, German, French and Japanese. English is the source, and what a reader of any other language gets. The app finds the files by itself.

**No native speaker has read the Spanish, German, French and Japanese texts.** Have someone read them before you rely on them.

## Add a language

1. Copy `messages/en.json` to a file named by the shortest standard code of the language, such as `it`, or `es-MX` for the Spanish of Mexico. A longer name for the same language is refused, and the check gives the right one.
2. Translate the texts. Keep the keys and each `{name}` as they are.
3. Write every plural form that the language needs. Japanese has one, German two and Spanish three: `{count, plural, one {…} many {…} other {…}}`. The check names the ones that are missing.
4. Run `node apps/app/scripts/messages.ts`, then `vp run check`. Commit the new file and `src/language/catalogs.gen.ts`. The dev server and the build also write that file.

An agent does the same. Each error of the check names the file, the key and the fix, and a missing text comes with its English.

## Add a text

1. Add the key to `messages/en.json` and to every other file.
2. Show it with `useTranslations("group")` in a component. In the server or in a script, use `translatorFor(await loadCatalog(language))`, and make a new one for each request, email or page.
3. Pass numbers, money, dates and lists in already written, with `useFormat()` in a component or `formatFor(language, timeZone)` elsewhere. Money takes the currency of the payment. A date is in UTC when no time zone is known.

A message may have `{name}`, `plural` and `selectordinal`. The check refuses the rest of ICU, such as `{x, date}` and tags, because it cannot compare them between languages yet.

## Which language a person sees

The app takes the saved choice, then the list of the browser, then English. For each of them it takes the exact file, then the language with no region, then another region. It never takes another script, so a reader of Traditional Chinese does not get Simplified.

`useChooseLanguage` switches the page at once and saves the choice. Where the browser blocks storage, the choice holds until the page loads again. Signing out clears all storage, so it clears the choice too.

Fonts are the ones of the system, so no script needs a download.

## Errors from the API

The API sends a `code`, never a sentence. `useProblemText` and `useFieldErrorText` turn it into text. For a new code, add it to `ProblemCode` in `app/problem.ts` or to `FieldIssue` in `foundation/field-issues.ts`, then add its text under `problem` or `field`. The code of an action needs only its text under `problem`, with no placeholder. A code that the page does not know gets a general text.

## English on purpose

Logs, error messages of exceptions, the descriptions of actions and these docs stay in English.

## What holds each part

| Not allowed                                                         | Held by                        |
| ------------------------------------------------------------------- | ------------------------------ |
| A wrong file name, key, placeholder or plural form, or a stale list | `check:messages`               |
| A wrong key or placeholder in code, or an API code with no text     | Types                          |
| A code of an action with no text                                    | `test/server/contract.test.ts` |
| Text in JSX, in a visible prop or in `document.title`               | `languages/no-literal-text`    |
| A second language in the download, or a flash of another one        | `e2e/languages.spec.ts`        |

Review only, because no tool holds it:

- a text that reaches a component from another file or through a function
- the quality of a translation

All five languages read from left to right, and nothing here is made for one that reads from right to left.
