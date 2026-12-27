<!-- only: template -->

# One code base for two hosts

**What.** A project will run on Cloudflare Workers or on your own server. What only one host has, such as its tracing or the way it starts jobs, sits behind a small interface of ours. Today only Workers is in the repo. The own server is still being built.

**Why.** People should be able to leave a host without writing the app again. And an interface with two real users is honest. With one, it is a guess.

**What we gave up.** Nothing in the base may need a feature of one host, so there are no Durable Objects, no Queues and no Workflows. Each part of a host is written and tested twice.

<!-- end -->
