// foundation: one wide event per request. Plain plumbing, imports nothing from the project.
//
// Every request and job emits exactly one structured line at the end, with every field
// that matters. A log tool indexes the JSON fields, so product and engineering
// questions become queries over one stream. No analytics SDK.

export type FieldValue = string | number | boolean | null;

export interface WideEvent {
  readonly set: (key: string, value: FieldValue) => void;
  readonly snapshot: () => Readonly<Record<string, FieldValue>>;
}

export const createWideEvent = (initial: Readonly<Record<string, FieldValue>>): WideEvent => {
  const fields = new Map<string, FieldValue>(Object.entries(initial));

  return {
    set: (key, value) => {
      fields.set(key, value);
    },
    snapshot: () => Object.fromEntries(fields),
  };
};

// Never put secrets, tokens or personal data in here. IDs only.
export const emit = (event: WideEvent): void => {
  console.log(JSON.stringify(event.snapshot()));
};

// The same line, for a failure that no request shows. Hosts tell errors from the rest by it.
export const emitError = (event: WideEvent): void => {
  console.error(JSON.stringify(event.snapshot()));
};
