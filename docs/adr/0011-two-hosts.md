<!-- only: template -->

# One code base for two hosts

**What.** A project runs on Cloudflare Workers or on your own server, and the setup script removes the files of the other. What differs, such as the limits on calls, the traces and the way jobs start, is behind `apps/app/hosting/host.ts`. Lint keeps the packages of a host out of `src/`.

**Why.** People should be able to leave a host without writing the app again. And an interface with two real users is honest. With one, it is a guess.

**What we gave up.** Nothing in the base may need a feature of one host, so there are no Durable Objects, no Queues and no Workflows. Each part of a host is written and tested twice. The own server has not run on a real server yet.

<!-- end -->
