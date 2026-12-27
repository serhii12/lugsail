// How an action, a job and a mail are named and described in the code.

// Two words or more, such as rename_tenant.
export const NAME = /^[a-z]+(?:_[a-z0-9]+)+$/u;

// One sentence of at most 200 characters, with a full stop.
export const SENTENCE = /^(?=.{1,200}$)(?!.*[.!?]\s).*[^\s.!?]\.$/u;
