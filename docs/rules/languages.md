# Languages

Every text that a person reads is in `apps/app/messages`. There is one file for each language, and English is the source. The app finds the files by itself.

## Add a language

1. Copy `messages/en.json` to a file named by the standard code of the language, such as `es.json` or `pt-BR.json`.
2. Translate the texts. Keep the keys, each `{name}` and each `<tag>` as they are.
3. Write every plural form that the language needs. Arabic has six: `{count, plural, zero {…} one {…} two {…} few {…} many {…} other {…}}`. The check names the ones that are missing.
4. Run `vp run @lugsail/app#messages`, then `vp run check`. Commit the new file and `src/language/catalogs.gen.ts`. The dev server and the build also write that file.

An agent does the same. Each error of the check names the file, the key and the fix, and a missing text comes with its English.

## Add a text

1. Add the key to `messages/en.json` and to every other file.
2. Show it with `useTranslations("group")` in a component. In the Worker or in a build script, use `translatorFor(await loadCatalog(language))`, and make a new one for each request, email or page.
3. Pass numbers, money, dates and lists in already written, with `useFormat()` in a component or `formatFor(language, timeZone)` elsewhere. Money takes the currency of the payment. A date is in UTC when no time zone is known.
4. Put a tag around a name or an ID that a person or a system made: `Signed in as <user>{name}</user>`. Show it with `t.rich` and `isolate`, which makes a `<bdi>`. Without it, the letters can change places in right-to-left text. Outside a message, write `<bdi>`.

A message may have `{name}`, `plural`, `selectordinal` and tags. The check refuses the rest of ICU, such as `select` and `{x, date}`, because it cannot compare them between languages yet.

## Which language a person sees

The app takes the saved choice, then the list of the browser, then English. `saveLanguage` saves a choice, and the page shows it after a reload. Signing out clears all storage, so it clears the choice too.

A region falls back to its language, so `es-MX` gets `es`. It never falls back to another script, so `zh-TW` does not get `zh-Hans`.

Fonts are the ones of the system, so no script needs a download.

## Errors from the API

The API sends a `code`, never a sentence. `useProblemText` and `useFieldErrorText` turn it into text. For a new code, add it to `ProblemCode` in `app/problem.ts` or to `FieldIssue` in `foundation/field-issues.ts`, then add its text under `problem` or `field`. A code that a newer server sends gets a general text.

## English on purpose

Logs, error messages of exceptions, the descriptions of actions and these docs stay in English.

## What holds each part

| Not allowed                                                           | Held by                           |
| --------------------------------------------------------------------- | --------------------------------- |
| A missing or unknown key, placeholder, tag or plural form             | `check:messages`                  |
| A language that the runtime does not know, or ICU that is not checked | `check:messages`                  |
| A stale `catalogs.gen.ts`                                             | `check:messages`                  |
| A wrong key or placeholder in code                                    | Types                             |
| An API code with no text                                              | Types                             |
| Text in a component or in a visible prop                              | `languages/no-literal-text`       |
| Left and right in styles where start and end exist                    | `languages/no-physical-direction` |
| A second language in the download, or a flash of another one          | `e2e/languages.spec.ts`           |

Review only, because no tool holds it:

- a one-word text that reaches a component through a variable
- `t` for a message with a tag, which needs `t.rich`: the page shows the key and logs an error
- a name with no `<bdi>`
- the quality of a translation

`test/messages` has parts of Spanish, Arabic and Japanese for the tests. They are in the test and e2e modes only. English fills what they leave out, so they need no change when a text is added.
