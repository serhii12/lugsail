# A provider signs people in, and we keep no passwords

**What.** Sign-in goes through any OpenID Connect provider, set in `SIGN_IN`. The app keeps the user ID that the provider sends, and a hash of its own session token.

**Why.** Passwords bring resets, leaks, second factors and guessing attacks. A provider does this all day. And a database without passwords is worth less to a thief.

**What we gave up.** You depend on one more service. A change of provider means a migration of every account, as `docs/accounts.md` says. A person who is disabled at the provider keeps their session here for up to 7 days, unless you end it.

**Later.** The app now makes [its own user IDs](0013-user-ids-of-our-own.md). So it no longer keeps the ID of the provider as the user ID, and a change of provider no longer changes every account.
