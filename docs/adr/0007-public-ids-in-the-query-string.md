# The ID of a shared page is in the query string

**What.** A thing with no account has a long random ID, and whoever has it can read the thing. Such an ID is in the query string, as in `/r?id=<id>`, and never in the path. The start-up refuses it in a path, and `deploy:check` refuses logs that keep the query string.

**Why.** The host writes the path of every request in its traces, and has no setting to leave it out. It can leave out the query string. An ID in a path would hand each private result to anyone who can read the traces.

**What we gave up.** The address is less pretty. A signed-in address may still have IDs in its path, because there the ID alone opens nothing.
