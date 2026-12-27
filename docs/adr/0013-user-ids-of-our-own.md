# The app makes its own user IDs

**What.** A user ID is a random UUID that the app makes at the first sign-in. The table `identities` maps the issuer and the `sub` of a provider to it. `SIGN_IN` is a list, so an old and a new provider can work side by side. This replaces the part of [the decision on sign-in](0002-sign-in-through-a-provider.md) where the app keeps the ID that the provider sends.

**Why.** A provider gives other IDs than the last one for the same people. With their IDs in every table, a change of provider was a migration of every account, in one cut. Now it is a few rows, and nobody loses a session.

**What we gave up.** Each call with a token reads one more row. The browser signs in at one provider at a time, so the change is one cut for everyone. Only the owner of the database can tie a new identity to a user, by hand. We never do it by email, because whoever can set an email at one provider could take an account. Support cannot find a person by email here. A page where people tie their own accounts would change the first two.
