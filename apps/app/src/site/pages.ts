import { Landing } from "./landing.tsx";
import type { WrittenPage } from "./site.ts";

export const WRITTEN_PAGES: ReadonlyArray<WrittenPage> = [
  { path: "/", texts: "landing", Content: Landing },
];
