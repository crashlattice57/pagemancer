export function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** The settings block at the top of a Markdown or Astro file. */
export function frontmatter(content: string) {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(content)) return null;
  return /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(content);
}
