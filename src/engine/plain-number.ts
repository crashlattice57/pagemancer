/** A number the way code writes it, from the way a person types it: "1,250" is 1250. Null when it is not one. */
export function plainNumber(text: string): string | null {
  const digits = text.trim().replace(/^[$€£]\s*/, '').replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
  return /^(?:0|[1-9]\d{0,14})(?:\.\d{1,10})?$/.test(digits) ? digits : null;
}
