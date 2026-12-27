# Five languages from the first day

**What.** Every text that a person reads is in `messages/`, in English, Spanish, German, French and Japanese. English is the source and the fallback. The check fails when a text is missing in one of them. Mails are in English only.

**Why.** To add languages to a finished app, someone has to find every sentence in it. With them from the start, no sentence hides in the code. Japanese keeps us honest about word order and plurals.

**What we gave up.** Each new text needs five versions, even for a small app. An agent writes them, and no native speaker has read them yet. A language that reads from right to left needs more work.
