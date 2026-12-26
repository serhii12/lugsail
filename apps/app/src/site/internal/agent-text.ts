const ENTITIES = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#x27;", "'"],
]);

// The text of a page as Markdown. It reads only what React wrote, so every tag is closed and every
// attribute has double quotes. The links between languages are for people, so they stay out.
export const agentText = (html: string): string =>
  html
    .replace(/^[^]*<main\b[^>]*>/u, "")
    .replaceAll(/<\/main>[^]*$|<nav\b[^]*?<\/nav>/gu, "")
    .replaceAll(/<img\b[^>]*? src="([^"]*)"[^>]*>/gu, (image, src: string) => {
      const [, alt = ""] = / alt="([^"]*)"/u.exec(image) ?? [];

      return `![${alt}](${src})`;
    })
    .replaceAll(/<a\b[^>]*? href="([^"]*)"[^>]*>([^]*?)<\/a>/gu, "[$2]($1)")
    .replaceAll(/<h([1-6])\b[^>]*>/gu, (_tag, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replaceAll(/<li\b[^>]*>/gu, "\n- ")
    .replaceAll(/<\/?(?:p|h[1-6]|ul|ol|div|section|article|footer|header)\b[^>]*>/gu, "\n\n")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll(/&(?:amp|lt|gt|quot|#x27);/gu, (entity) => ENTITIES.get(entity) ?? entity)
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim()
    .concat("\n");
