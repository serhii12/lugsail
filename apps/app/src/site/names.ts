// What a page may report to the server, which refuses every other name. Add the names of a product
// here, and never let one hold an ID or a word that a person typed.
export const EVENTS = ["page_viewed", "app_opened"] as const;

export type EventName = (typeof EVENTS)[number];

// Pages that the Worker makes from data. Their address has an ID, so they report this name.
export const DATA_PAGES = ["result"] as const;

export type DataPageName = (typeof DATA_PAGES)[number];

// Put this on a link or a button of a public page, and a click reports the event.
export const reports = (event: EventName) => ({ "data-event": event });
