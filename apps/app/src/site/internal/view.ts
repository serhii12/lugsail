// The only script of a public page. It loads on every one, so it imports nothing.
const page = document.querySelector<HTMLElement>("script[data-page]")?.dataset["page"];

// A report that fails or takes too long is lost in silence: the reader came for the page, and nothing
// on it depends on the answer.
const report = (name: string | undefined): void => {
  void fetch("/api/events/named", {
    method: "POST",
    keepalive: true,
    credentials: "omit",
    signal: AbortSignal.timeout(10_000),
    referrerPolicy: "no-referrer",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, page }),
  }).catch(() => undefined);
};

report("page_viewed");

document.addEventListener("click", ({ target }) => {
  const reporter = target instanceof Element ? target.closest<HTMLElement>("[data-event]") : null;

  if (reporter !== null) {
    report(reporter.dataset["event"]);
  }
});
