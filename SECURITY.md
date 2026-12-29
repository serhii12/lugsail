# Security

## Report a problem

Do not open a public issue for a security problem. Report it in private:

1. Open the **Security and quality** tab of this repository on GitHub.
2. Choose **Report a vulnerability**.

<!-- only: template -->

Or go [straight to the form](https://github.com/serhii12/lugsail/security/advisories/new). You need a GitHub account.

<!-- end -->

Please say:

- what you found, and where
- how to make it happen
- what an attacker gains

Do not include real personal data or secrets in the report.

<!-- only: template -->

## Which version

There are no releases. A fix goes to `main`. A project that was made before does not get it by itself, so its owner has to copy the change.

<!-- end -->

## What the checks hold

`AGENTS.md` lists the security rules of this code. Most of them name the check that holds them. CI scans every change for secrets and for known problems in dependencies. The workflow `audit` does the same each Monday, because a problem can become known when nobody pushes. In a public repo, GitHub [turns it off after 60 days with no activity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
