const FILLER = new Set(["a", "an", "the", "of", "to", "and", "for", "in", "on", "this", "that"]);

const MAX_RESTATING_WORDS = 6;

const wordsOf = (text: string): readonly string[] =>
  text
    .replaceAll(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .map((word) => (word.length > 3 ? word.replace(/(?:es|s|ed|ing)$/u, "") : word));

// True when every word of the comment is already in the line of code.
export const repeats = (line: string, code: string): boolean => {
  const words = wordsOf(line).filter((word) => !FILLER.has(word));

  if (words.length === 0 || words.length > MAX_RESTATING_WORDS) return false;

  if (/^\{?\/[/*]/u.test(code)) return false;

  const known = new Set(wordsOf(code));

  return words.every((word) => known.has(word));
};
