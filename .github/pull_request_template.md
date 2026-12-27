## What changes, and why

<!-- One thing. Link the issue: Closes #123 -->

## What I did not check

<!-- What is left open, or what you are not sure about. "Nothing" is a fine answer if it is true. -->

## Checks

- [ ] `vp run check` passes
- [ ] There is a test that fails without this change
- [ ] No lint rule is off, and there is no new `oxlint-disable` comment

Only if it fits. Delete the rest:

- [ ] Client, entry of the server or `hosting/`: `vp run @lugsail/app#e2e` passes
- [ ] An action: `docs/system.md` and `docs/actions.json` are made again, and I read the diff
- [ ] An action with `allowed: "anyone"`: I read it twice
- [ ] A security control: a test fails when the control is removed
- [ ] The database: every adapter has the change, and `test/contracts` covers it
- [ ] The setup script, or a file for one host or database: `vp run template:check` passes
