# Comments

People read interfaces. Agents read implementations. Comments follow from that.

## Interface files

Interface files are `business/<feature>/<feature>.ts`, `foundation/*.ts` and `database/adapter.ts`.

- Open with one plain sentence that says what the file is for. Leave a blank line after it. Without the blank line, sorting the imports can move it.
- Add one short sentence to an export or a contract method when its name and type do not say enough. Say what it promises, not how it works.

## Everything else

Implementation, routes, tests and config have no comments by default. Write one only for:

- a why that the code cannot show, such as a limit of a platform or a simpler way that was rejected
- a hazard: what breaks if someone changes this
- a link between two places that must change together
- a required marker: `SAFETY:`, a license header, or `-- allow:` and `-- contract:` in SQL

A config file may explain a setting when its effect is not obvious. One line each.

Keep a comment to one or two lines. If it needs a paragraph, make the code simpler or write a decision record. A better name beats a comment.

## The three fixes

`vp check --fix` changes a comment in three cases only. The comment must be on lines of its own, between statements or members. In JSX, in an expression, a call, an object or an array, or at the end of a code line, it is only reported.

1. A separator line is deleted. It has at least four of `- = * _ # ~`, with or without spaces, and nothing else.
2. A JSDoc block with no tag becomes `//` lines. The text stays the same.
3. A `//` line is deleted when it is only the name that the next line declares, such as `// user name` above `const userName`. Separator lines around it go too.

Everything else is reported and never changed. A wrong report costs a minute. A wrong deletion costs a reason that nobody can get back. Even these three are only reported when the code around them would need the formatter again.

## What holds each part

These are lint rules for `.ts` and `.tsx`.

| Not allowed                                          | Held by                            |
| ---------------------------------------------------- | ---------------------------------- |
| A comment that is only the name on the next line     | `anti-slop/no-restating-comments`  |
| A separator line, a section title or a phase title   | `anti-slop/no-section-comments`    |
| JSDoc with no tag                                    | `anti-slop/no-jsdoc-without-tags`  |
| A header on a file that is not an interface file     | `anti-slop/no-file-header-comment` |
| Steps told as a story, or who did the work           | `anti-slop/no-narration-comments`  |
| A finding, a ticket, a review or an acceptance check | `comments/no-process-comments`     |
| More than two lines of text outside interface files  | `comments/max-comment-lines`       |
| An interface file with no opening sentence           | `comments/interface-opening`       |

A comment right above the first import is about that import, so it is no header. It is one when it starts with `app:`, `client:`, `business:` or `foundation:`, or names its own file.

No rule reports or changes a comment that a tool or a lawyer reads: JSDoc with a tag, directives such as `@ts-expect-error` and `oxfmt-ignore`, `SAFETY:` and license lines. The one list is in `tools/oxlint/anti-slop/shared/comments.ts`.

Review only, because no tool holds it:

- a comment that repeats the code in other words
- whether a comment gives a real why, hazard or link
- a pointer to another file or document as the only content
- a mention of another repo
- a JSDoc tag that adds nothing to the type
- comments in `.sql`, `.sh` and `.yml` files

The paths of interface files are one setting, `settings.comments.interfaceFiles`, in the root `vite.config.ts`.
