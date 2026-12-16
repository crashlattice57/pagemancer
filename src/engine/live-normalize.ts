export function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}
