import { vi } from "vite-plus/test";

// Keeps the wide events of a test in place of printing them. Undo it with vi.restoreAllMocks().
export const captureEvents = () => {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });

  return { last: () => JSON.parse(lines.at(-1) ?? "{}"), text: () => lines.join("\n") };
};
