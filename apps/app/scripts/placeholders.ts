// Split, so that renaming the project does not change what this check looks for.
export const PLACEHOLDERS = [["example", "com"].join("."), ["lug", "sail"].join("")];

export const placeholderProblems = <Setting>(
  settings: Readonly<Record<string, Setting>>,
): ReadonlyArray<string> =>
  Object.entries(settings).flatMap(([name, value]) => {
    const found = JSON.stringify(value).toLowerCase();

    return PLACEHOLDERS.flatMap((placeholder) =>
      found.includes(placeholder)
        ? [`The production setting ${name} still has the placeholder "${placeholder}".`]
        : [],
    );
  });
