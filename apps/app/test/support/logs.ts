import { vi } from "vite-plus/test";

// Keeps the wide events of a test in place of printing them. Undo it with vi.restoreAllMocks().
export const captureEvents = () => {
  const lines: string[] = [];
  const errors: string[] = [];

  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    lines.push(line);
    errors.push(line);
  });

  return {
    last: () => JSON.parse(lines.at(-1) ?? "{}"),
    text: () => lines.join("\n"),
    errors: () => errors.map((line) => JSON.parse(line)),
  };
};
