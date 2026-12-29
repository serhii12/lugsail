// Each must fit inside the next one, up to `stop_timeout` in config/deploy.yml.
export const TIMEOUTS = {
  // kamal-proxy keeps an idle connection open with no limit of its own. If this server closed one
  // first, the next request on it would fail.
  keepAliveTimeout: 65_000,
  // Longer, or Node could end a connection that is in use again.
  headersTimeout: 66_000,
};

// The longest request takes 18 seconds. A mail has 15.
export const DRAIN_MS = 18_000;

// Before Docker kills the process.
export const GIVE_UP_MS = 25_000;
