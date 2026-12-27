# A rule has a check, or it says "review only"

**What.** Each rule in `AGENTS.md` names the lint rule, the type or the test that fails when someone breaks it. The few that no tool can hold say "review only".

**Why.** Agents write most of the code here. An agent forgets a sentence in a long document, and so does a person in a hurry. Neither gets past a check that fails.

**What we gave up.** A new rule costs more, because it needs a check. Sometimes a check stops code that is fine, and then you change the rule in the open. You do not switch it off in one place.
