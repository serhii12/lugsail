import type { LocalMode } from "../modes.ts";

// Vite and the scripts must use the same folder.
export const localStatePath = (mode: LocalMode): string => `.cloudflare/state/${mode}`;
