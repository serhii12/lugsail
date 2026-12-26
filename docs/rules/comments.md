# Comments

People read interfaces. Agents read implementations. Comments follow from that.

## Interface files

An interface file is `business/<feature>/<feature>.ts`. The exported contract of a `foundation` module follows the same idea, but it gets no opening comment.

- Open with one plain sentence that says what the feature is for. Leave a blank line after it.
- Add one short sentence to an export or a contract method when its name and type do not say enough. Say what it promises, not how it works.

## Everything else

Implementation, routes, tests and config have no comments by default. Write one only for:

- a why that the code cannot show, such as a limit of a platform or a simpler way that was rejected
- a hazard: what breaks if someone changes this
- a link between two places that must change together
- a required marker: `SAFETY:`, a license header, or `-- allow:` and `-- contract:` in SQL

A config file may explain a setting when its effect is not obvious. One line each.

Keep a comment to one or two lines. If it needs a paragraph, make the code simpler or write a decision record. A better name beats a comment.

## What holds each part

These are lint rules for `.ts` and `.tsx`. "Fixed" means `vp check --fix` repairs it. "Reported" means you rewrite it, because it can hold a real reason.

| Not allowed                                          | Held by                            | Repair                              |
| ---------------------------------------------------- | ---------------------------------- | ----------------------------------- |
| A comment that repeats the code                      | `anti-slop/no-restating-comments`  | Fixed: deleted                      |
| A separator line                                     | `anti-slop/no-section-comments`    | Fixed: deleted, the text stays      |
| JSDoc with no tag                                    | `anti-slop/no-jsdoc-without-tags`  | Fixed: turned into `//`, text stays |
| A section or phase title                             | `anti-slop/no-section-comments`    | Reported                            |
| A header on a file that is not an interface file     | `anti-slop/no-file-header-comment` | Reported                            |
| Steps told as a story, or who did the work           | `anti-slop/no-narration-comments`  | Reported                            |
| A finding, a ticket, a review or an acceptance check | `comments/no-process-comments`     | Reported                            |
| More than two lines of text outside interface files  | `comments/max-comment-lines`       | Reported                            |
| An interface file with no opening sentence           | `comments/interface-opening`       | Reported                            |

License headers and `SAFETY:` comments may be longer than two lines, and no fix touches them.

A few repeats and separators are only reported. The formatter would reflow the code around them, for example inside a short array. Delete those by hand.

Review only, because no tool holds it:

- whether a comment gives a real why, hazard or link
- a pointer to another file or document as the only content
- a mention of another repo
- a JSDoc tag that adds nothing to the type
- comments in `.sql`, `.sh` and `.yml` files

The path of an interface file is one setting, `settings.comments.interfaceFiles`, in the root `vite.config.ts`.
