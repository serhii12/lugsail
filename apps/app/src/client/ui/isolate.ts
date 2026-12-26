import { createElement, type ReactNode } from "react";

// For a name or an ID inside a message, so that its letters never reorder right-to-left text.
export const isolate = (text: ReactNode) => createElement("bdi", null, text);
