# A store method is one whole atomic step

**What.** Business code asks a store for a complete step, such as "rename it if the version matches, and write the event". No transaction and no SQL type leaves the store. The same tests in `test/contracts` run on every database.

**Why.** A transaction that business code opens gets a network call in the middle sooner or later, and then it blocks others. It also ties the rules to one database.

**What we gave up.** Two features cannot share a transaction by calling each other. A step that touches both needs a store method of its own, so some SQL is written twice.
