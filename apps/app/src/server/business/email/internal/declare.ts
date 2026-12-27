import type { EmailKind } from "../email.ts";

const NAME = /^[a-z]+(?:_[a-z0-9]+)+$/u;
const SENTENCE = /^(?=.{1,200}$)(?!.*[.!?]\s).*[^\s.!?]\.$/u;

const declared = new Map<string, EmailKind>();

// A type parameter turns off the compiler's check for unknown properties. This puts it back.
export type OnlyKnown<K> = { readonly [P in Exclude<keyof K, keyof EmailKind>]: never };

export const declareEmail = <K extends EmailKind>(kind: K): K => {
  if (!NAME.test(kind.name) || !SENTENCE.test(kind.does)) {
    throw new Error(`${kind.name}: a mail needs a name such as report_ready, and one sentence.`);
  }

  // Only the dev server has `hot`, and it runs an edited file again.
  if (declared.has(kind.name) && import.meta.hot === undefined) {
    throw new Error(`Two mails are named ${kind.name}. Give one of them another name.`);
  }

  declared.set(kind.name, kind);

  return kind;
};

export const declaredEmails = (): ReadonlyMap<string, EmailKind> => declared;
